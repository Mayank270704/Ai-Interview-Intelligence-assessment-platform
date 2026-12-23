"""Interview turn orchestration across the existing interview intelligence components."""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
from app.ai.answer_intelligence.dont_know import as_dont_know, is_dont_know
from app.ai.evaluation_engine.evaluator import AnswerEvaluator
from app.ai.interviewer_brain.orchestrator import InterviewerBrainOrchestrator
from app.ai.knowledge_intelligence.knowledge_state import KnowledgeStateTracker
from app.ai.question_engine.experience import JUNIOR_MAX_YEARS, difficulty_ceiling, estimate_experience_years
from app.ai.question_engine.generator import QuestionGenerator
from app.core.exceptions import InterviewPipelineError
from app.db.models import InterviewTurn
from app.db.repositories import interview_repository, resume_repository
from app.schemas.answer import AnswerAnalysis
from app.schemas.evaluation import AnswerEvaluation
from app.schemas.interview_decision import DifficultyDirection, InterviewDecision
from app.schemas.knowledge import RetrievedKnowledge
from app.schemas.knowledge_state import CandidateKnowledgeState
from app.schemas.question import GeneratedQuestion, QuestionDifficulty
from app.schemas.resume import CandidateProfile
from app.services.interview import turn_rules

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

DIFFICULTY_LEVELS: tuple[QuestionDifficulty, ...] = ("easy", "medium", "hard")


class InterviewTurnService:
    """Run one interview turn by coordinating the existing intelligence components.

    The service owns no interview reasoning of its own: the Interviewer Brain decides the
    action, the Question Engine phrases the question, Answer Intelligence analyzes the
    answer, the Evaluation Engine assesses the evidence, and the Knowledge State tracker
    records what the evidence implies. It is transport-independent, and when a database
    session is supplied it persists each turn through the interview repository so the
    interview can be reconstructed later.
    """

    def __init__(
        self,
        interview_id: str,
        interview_objective: str,
        candidate_profile: CandidateProfile | None = None,
        difficulty: QuestionDifficulty = "medium",
        session: "Session | None" = None,
    ):
        """Initialize an interview turn pipeline for one interview."""
        if not interview_objective.strip():
            raise ValueError("An interview objective is required to start an interview.")

        self.interview_id = interview_id
        self.interview_objective = interview_objective.strip()
        self.candidate_profile = candidate_profile
        self.difficulty: QuestionDifficulty = difficulty
        # The level the candidate picked at the start; with their experience it sets
        # how hard the interview may get on its own (see _select_difficulty).
        self.chosen_difficulty: QuestionDifficulty = difficulty
        self.experience_years: float | None = estimate_experience_years(candidate_profile)
        self.session = session

        self.brain = InterviewerBrainOrchestrator(interview_id)
        self.question_generator = QuestionGenerator()
        self.answer_analyzer = AnswerAnalyzer()
        self.evaluator = AnswerEvaluator()
        self.knowledge_tracker = KnowledgeStateTracker()

        self.knowledge_state = CandidateKnowledgeState()
        # Every question asked so far, in order: the topic and claim rules read it.
        self.asked_questions: list[GeneratedQuestion] = []
        self.current_question: GeneratedQuestion | None = None
        self._current_turn: InterviewTurn | None = None
        self.last_answer_analysis: AnswerAnalysis | None = None
        self.last_evaluation: AnswerEvaluation | None = None
        self.last_decision: InterviewDecision | None = None
        self.last_answered_turn: InterviewTurn | None = None

        self._sync_pending_claims()

    @property
    def early_career(self) -> bool:
        """0-2 years of work (or none) and not chosen hard: question content stays at their level."""
        return (
            self.experience_years is not None
            and self.experience_years <= JUNIOR_MAX_YEARS
            and self.chosen_difficulty != "hard"
        )

    @property
    def current_turn_id(self) -> str | None:
        """Identifier of the persisted turn currently awaiting an answer."""
        return self._current_turn.id if self._current_turn is not None else None

    @property
    def current_turn_number(self) -> int | None:
        """1-based position of the turn currently awaiting an answer."""
        return self._current_turn.turn_number if self._current_turn is not None else None

    def start_interview(
        self, retrieved_knowledge: list[RetrievedKnowledge] | None = None
    ) -> GeneratedQuestion:
        """Generate the opening question from the candidate context and interview objective."""
        if self.current_question is not None:
            raise ValueError(
                f"Interview {self.interview_id} has already produced a question."
            )

        opening_claim = turn_rules.opening_claim(self.candidate_profile)
        if opening_claim is not None:
            # Start from the candidate's own work, asked directly, so the answer tests it.
            opening_decision = turn_rules.claim_decision(
                opening_claim,
                "Opening turn: no answers yet, so the interview starts from the candidate's own "
                f"work for the objective ({self.interview_objective}), asking about a resume claim directly.",
            )
        else:
            opening_decision = InterviewDecision(
                action="EXPLORE_RELATED_CONCEPT",
                target_concept=self.interview_objective,
                reasoning=(
                    "Opening turn: no candidate answers have been collected yet, so the "
                    "interview starts on the stated interview objective."
                ),
                reasoning_evidence=[],
                difficulty_direction="maintain",
                next_topic=self.interview_objective,
                confidence="low",
            )

        try:
            question = self.question_generator.generate_question(
                decision=opening_decision,
                difficulty=self.difficulty,
                candidate_profile=self.candidate_profile,
                retrieved_knowledge=retrieved_knowledge,
                early_career=self.early_career,
            )
        except ValueError as exc:
            raise InterviewPipelineError(str(exc)) from exc

        question = self._with_claim_ids(question, opening_decision)
        self.brain.conversation_state.current_topic = question.target_concept
        self.current_question = question
        self.asked_questions.append(question)
        self._persist_question(question)
        return question

    def submit_answer(
        self,
        answer: str,
        retrieved_knowledge: list[RetrievedKnowledge] | None = None,
        *,
        final: bool = False,
    ) -> GeneratedQuestion | None:
        """Run a full interview turn on the candidate's answer and return the next question.

        With final=True the answer is analysed, evaluated and recorded exactly as any
        other, but no next decision is reasoned out and no next question is generated:
        None is returned and the interview has no pending turn afterwards.
        """
        if self.current_question is None:
            raise ValueError(
                f"Interview {self.interview_id} has no pending question to answer."
            )
        if self._current_turn is not None and self._current_turn.answer is not None:
            raise ValueError(
                f"Interview turn {self._current_turn.id} has already been answered."
            )

        asked_question = self.current_question

        try:
            analysis = self.answer_analyzer.analyze_answer(
                question=asked_question.question,
                answer=answer,
                candidate_profile=self.candidate_profile,
                interview_context=self.brain.get_interview_state(),
                known_concepts=[entry.concept for entry in self.knowledge_state.concept_states],
            )
            # "I don't know" is an honest answer: incomplete, never vague.
            dont_know = is_dont_know(answer, analysis)
            if dont_know:
                analysis = as_dont_know(analysis)
            evaluation = self.evaluator.evaluate_answer(
                question=asked_question.question,
                answer=answer,
                answer_analysis=analysis,
            )
            self.knowledge_state = self.knowledge_tracker.update_from_answer(
                question=asked_question.question,
                answer=answer,
                answer_analysis=analysis,
                answer_evaluation=evaluation,
                current_state=self.knowledge_state,
                resume_claims=(
                    self.candidate_profile.claims if self.candidate_profile else None
                ),
                asked_claim_ids=[
                    claim_id
                    for claim_id in [asked_question.resume_claim_id, *asked_question.named_claim_ids]
                    if claim_id
                ],
                dont_know=dont_know,
            )

            self._sync_pending_claims()

            if final:
                decision = self._final_decision(asked_question)
                question = None
            else:
                decision, question = self._decide_and_ask(
                    asked_question, answer, analysis, evaluation, retrieved_knowledge, dont_know=dont_know
                )
        except ValueError as exc:
            raise InterviewPipelineError(str(exc)) from exc

        self._persist_answer(answer, analysis, evaluation, decision)

        self.last_answer_analysis = analysis
        self.last_evaluation = evaluation
        self.last_decision = decision
        self.current_question = question
        if question is None:
            self._current_turn = None
            return None
        self.asked_questions.append(question)
        self._persist_question(question)
        return question

    def _decide_and_ask(
        self,
        asked_question: GeneratedQuestion,
        answer: str,
        analysis: AnswerAnalysis,
        evaluation: AnswerEvaluation,
        retrieved_knowledge: list[RetrievedKnowledge] | None,
        dont_know: bool = False,
    ) -> tuple[InterviewDecision, GeneratedQuestion]:
        """Let the Interviewer Brain choose the next action and phrase the next question.

        The brain's decision is redirected only by the fixed interview rules (see
        turn_rules.py): the topic limit, moving on after "I don't know", and asking
        about resume claims early.
        """
        decision = self.brain.decide_next_action(
            candidate_profile=self.candidate_profile,
            question=asked_question.question,
            candidate_answer=answer,
            answer_analysis=analysis,
            answer_evaluation=evaluation,
            knowledge_state=self.knowledge_state,
            current_topic=asked_question.target_concept,
        )
        decision = self._apply_turn_rules(self._resolve_claim(decision), asked_question, dont_know)

        self.difficulty = self._select_difficulty(decision.difficulty_direction)

        question = self.question_generator.generate_question(
            decision=decision,
            difficulty=self.difficulty,
            candidate_profile=self.candidate_profile,
            answer_evaluation=evaluation,
            knowledge_state=self.knowledge_state,
            recent_turns=self.brain.conversation_state.get_recent_turns(3),
            explored_concepts=list(self.brain.conversation_state.explored_concepts),
            retrieved_knowledge=retrieved_knowledge,
            early_career=self.early_career,
        )
        return decision, self._with_claim_ids(question, decision)

    def _resolve_claim(self, decision: InterviewDecision) -> InterviewDecision:
        """Give a claim decision its claim's id.

        The brain names the claim in its own words and resolves only an exact match
        among the claims still pending. A reworded claim, or one already resolved, is
        still the claim the next question asks about, so it is found among all the
        resume claims; otherwise the question would show it as not tested.
        """
        if decision.action != "INVESTIGATE_CLAIM" or decision.resume_claim_id:
            return decision
        claim = turn_rules.claim_for_text(decision.resume_claim_to_investigate, self.candidate_profile)
        return decision if claim is None else decision.model_copy(update={"resume_claim_id": claim.identity})

    def _with_claim_ids(self, question: GeneratedQuestion, decision: InterviewDecision) -> GeneratedQuestion:
        """The claims this question asks about directly: the one its decision aimed at, if
        any, and any other the question's own text names."""
        claim_id = decision.resume_claim_id if decision.action == "INVESTIGATE_CLAIM" else None
        named = turn_rules.claims_named_in(question.question, self.candidate_profile, exclude=claim_id)
        return question.model_copy(update={"resume_claim_id": claim_id, "named_claim_ids": named})

    def _apply_turn_rules(
        self,
        decision: InterviewDecision,
        asked_question: GeneratedQuestion,
        dont_know: bool,
    ) -> InterviewDecision:
        """Redirect the decision when a fixed interview rule requires it."""
        asked = self.asked_questions or [asked_question]
        profile = self.candidate_profile
        same_topic = turn_rules.stays_on_topic(asked, decision, profile)
        reason: str | None = None
        if dont_know and same_topic:
            reason = "The candidate said they did not know, so the interview moves to a different topic."
        elif same_topic and turn_rules.topic_run(asked, profile) >= turn_rules.MAX_SAME_TOPIC_RUN:
            reason = (
                f"{turn_rules.MAX_SAME_TOPIC_RUN} questions in a row were on this topic, so the "
                "interview moves to a different one."
            )

        needed = turn_rules.claims_still_needed(asked, profile)
        slots_left = turn_rules.CLAIM_WINDOW - len(asked)
        claim_due = (
            needed > 0
            and slots_left <= needed
            and not turn_rules.counts_toward_claims(decision, asked, profile)
        )
        if reason is None and not claim_due:
            return decision
        if reason is None:
            reason = "The first questions ask about resume claims directly, from different projects."

        current = turn_rules.question_topic(asked_question, profile)
        claim = turn_rules.next_claim(asked, profile, avoid_topic=current)
        discussed = " ".join(
            f"{turn.get('question', '')} {turn.get('answer', '')}"
            for turn in self.brain.conversation_state.conversation_turns
        )
        topic = turn_rules.next_topic(
            asked,
            profile,
            avoid_topic=current,
            explored=self.brain.conversation_state.explored_concepts,
            discussed=discussed,
        )
        # The brain's difficulty direction still applies; only the topic changes.
        direction = decision.difficulty_direction
        if claim is not None and (claim_due or needed > 0 or topic is None):
            redirected = turn_rules.claim_decision(claim, reason, direction)
        elif topic is not None:
            redirected = turn_rules.topic_decision(topic, reason, direction)
        elif claim is not None:
            redirected = turn_rules.claim_decision(claim, reason, direction)
        else:
            return decision

        self._record_redirect(redirected, left_topic=current if same_topic else None)
        return redirected

    def _record_redirect(self, decision: InterviewDecision, left_topic: str | None) -> None:
        """Keep the brain's record of this turn in step with the redirected decision."""
        state = self.brain.conversation_state
        target = decision.next_topic or decision.target_concept
        if state.conversation_turns:
            state.conversation_turns[-1]["action"] = decision.action
            state.conversation_turns[-1]["target_concept"] = target
        state.current_topic = target
        if left_topic:
            state.mark_concept_explored(left_topic)

    @classmethod
    def load(
        cls,
        session: "Session",
        interview_id: str,
    ) -> "InterviewTurnService":
        """Rebuild the service for a stored interview, including its accumulated state."""
        interview = interview_repository.get_interview(session, interview_id)
        if interview is None:
            raise ValueError(f"Interview {interview_id} was not found.")

        profile = (
            resume_repository.load_candidate_profile(session, interview.resume_id)
            if interview.resume_id
            else None
        )
        service = cls(
            interview_id=interview.id,
            interview_objective=interview.objective,
            candidate_profile=profile,
            difficulty=interview.difficulty,
            session=session,
        )

        pending_claim_ids: list[str] | None = None
        for index, turn in enumerate(interview_repository.get_turns(session, interview_id)):
            question = GeneratedQuestion.model_validate(turn.question)
            service.asked_questions.append(question)
            service.difficulty = question.difficulty
            if index == 0:
                # The opening question is asked at the level the candidate chose.
                service.chosen_difficulty = question.difficulty

            if turn.answer is None:
                service.current_question = question
                service._current_turn = turn
                continue

            decision = (
                InterviewDecision.model_validate(turn.decision) if turn.decision else None
            )
            target_concept = decision.target_concept if decision else question.target_concept
            service.brain.conversation_state.add_turn(
                question=question.question,
                answer=turn.answer,
                action=decision.action if decision else None,
                target_concept=target_concept,
            )
            service.brain.conversation_state.current_topic = target_concept
            if decision and decision.action in {"CONCLUDE_TOPIC", "CHANGE_TOPIC"}:
                service.brain.conversation_state.mark_concept_explored(target_concept)
            if turn.knowledge_state:
                service.knowledge_state = CandidateKnowledgeState.model_validate(
                    turn.knowledge_state
                )
            pending_claim_ids = turn.pending_claim_ids

        service._restore_pending_claims(pending_claim_ids)
        service.difficulty = interview.difficulty
        # Running notes stored by an earlier version may predate the current rules; they
        # are always re-derived from each concept's latest state.
        if service.knowledge_state.concept_states:
            service.knowledge_state.summary = KnowledgeStateTracker.build_summary(
                service.knowledge_state.concept_states
            )
        return service

    def _persist_question(self, question: GeneratedQuestion) -> None:
        """Record a newly asked question as the interview's next turn."""
        if self.session is None:
            return
        self._current_turn = interview_repository.add_question_turn(
            self.session, self.interview_id, question
        )

    def _persist_answer(
        self,
        answer: str,
        analysis: AnswerAnalysis,
        evaluation: AnswerEvaluation,
        decision: InterviewDecision,
    ) -> None:
        """Record the answer and everything derived from it against the asked turn."""
        if self.session is None or self._current_turn is None:
            return
        self.last_answered_turn = interview_repository.record_answer(
            self.session,
            turn=self._current_turn,
            answer=answer,
            answer_analysis=analysis,
            evaluation=evaluation,
            decision=decision,
            knowledge_state=self.knowledge_state,
            pending_claim_ids=self.brain.conversation_state.pending_claim_ids,
        )
        interview_repository.update_interview_difficulty(
            self.session,
            self.interview_id,
            self.difficulty,
        )

    def _restore_pending_claims(self, pending_claim_ids: list[str] | None) -> None:
        """Restore the pending claim list recorded on the last answered turn."""
        if pending_claim_ids is None or self.candidate_profile is None:
            return
        pending = set(pending_claim_ids)
        for claim in self.candidate_profile.claims:
            if claim.identity not in pending:
                self.brain.mark_claim_investigated(claim.identity)

    def _sync_pending_claims(self) -> None:
        """Keep the brain's pending claims aligned with the accumulated verification state."""
        if self.candidate_profile is None:
            return

        verified = set(
            self.knowledge_tracker.sufficiently_verified_claim_ids(self.knowledge_state)
        )
        for claim in self.candidate_profile.claims:
            if claim.identity in verified:
                self.brain.mark_claim_investigated(claim.identity)
            else:
                self.brain.conversation_state.add_pending_claim(
                    claim.identity, claim.claim_text
                )

    def _final_decision(self, asked_question: GeneratedQuestion) -> InterviewDecision:
        """The recorded decision for the last allowed answer: the interview ends here."""
        return InterviewDecision(
            action="CONCLUDE_TOPIC",
            target_concept=asked_question.target_concept,
            reasoning=(
                "Final turn: the interview reached its answer limit, so it ends after this "
                "answer and no further question is asked."
            ),
            reasoning_evidence=[],
            difficulty_direction="maintain",
            should_probe_further=False,
            confidence="high",
        )

    def _select_difficulty(self, direction: DifficultyDirection) -> QuestionDifficulty:
        """Apply the decided difficulty direction to the current difficulty level.

        The interview never climbs above the ceiling set by the candidate's experience
        and chosen level: 0-2 years stays at medium or below unless they chose hard.
        """
        index = DIFFICULTY_LEVELS.index(self.difficulty)
        if direction == "increase":
            index = min(index + 1, len(DIFFICULTY_LEVELS) - 1)
        elif direction == "decrease":
            index = max(index - 1, 0)
        ceiling = DIFFICULTY_LEVELS.index(
            difficulty_ceiling(self.experience_years, self.chosen_difficulty)
        )
        if direction == "increase":
            index = min(index, max(ceiling, DIFFICULTY_LEVELS.index(self.difficulty)))
        return DIFFICULTY_LEVELS[index]
