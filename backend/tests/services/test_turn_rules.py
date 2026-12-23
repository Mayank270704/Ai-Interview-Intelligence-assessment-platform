"""The fixed interview rules: topic limit, moving on after "I don't know", claims asked early."""

from unittest.mock import MagicMock

import pytest

from app.ai.answer_intelligence.dont_know import as_dont_know, is_dont_know, says_dont_know
from app.schemas.answer import AnswerAnalysis, ConceptEvidence
from app.schemas.interview_decision import InterviewDecision
from app.schemas.question import GeneratedQuestion
from app.schemas.resume import CandidateIdentity, CandidateProfile, Claim, Project, Skill
from app.services.interview import turn_rules
from app.services.interview.turn_service import InterviewTurnService


def _claim(text: str, context: str) -> Claim:
    return Claim(claim_text=text, category="technical", context=context, resume_evidence=f"{text}.")


CLAIMS = [
    _claim("Built a FAISS index over course notes", "StudyBuddy RAG app"),
    _claim("Wrote the chunking step", "StudyBuddy RAG app"),
    _claim("Trained a CNN for leaf disease", "LeafScan"),
    _claim("Deployed the model with Flask", "LeafScan"),
]


def _profile() -> CandidateProfile:
    return CandidateProfile(
        identity=CandidateIdentity(full_name="Sam Fresher"),
        professional_summary="Final-year computer science student.",
        skills=[Skill(name="Python"), Skill(name="SQL")],
        projects=[Project(name="StudyBuddy RAG app"), Project(name="LeafScan")],
        claims=list(CLAIMS),
    )


def _analysis(**overrides) -> AnswerAnalysis:
    fields = dict(
        technical_correctness="partially_correct",
        demonstrated_concepts=["embeddings"],
        missing_concepts=[],
        incorrect_concepts=[],
        reasoning_quality="adequate",
        answer_relevance="high",
        technical_depth="moderate",
        completeness="partial",
        evidence=["Described the embedding step."],
    )
    fields.update(overrides)
    return AnswerAnalysis(**fields)


def _deepen(target: str = "embeddings") -> InterviewDecision:
    return InterviewDecision(
        action="DEEPEN",
        target_concept=target,
        reasoning="Probe further.",
        difficulty_direction="maintain",
        confidence="medium",
    )


def _service(analysis: AnswerAnalysis | None = None) -> InterviewTurnService:
    service = InterviewTurnService("interview-1", "RAG basics", candidate_profile=_profile())

    def fake_question(**kwargs):
        decision = kwargs["decision"]
        target = decision.next_topic or decision.target_concept
        return GeneratedQuestion(
            question=f"Tell me about {target}.", target_concept=target, difficulty=kwargs["difficulty"],
            intent=decision.action, resume_claim_id="made-up-by-the-model",
        )

    service.question_generator.generate_question = MagicMock(side_effect=fake_question)
    service.answer_analyzer.llm_client = MagicMock()
    service.answer_analyzer.llm_client.generate_structured.return_value = analysis or _analysis()
    service.brain.reasoning_engine.decide_next_action = MagicMock(return_value=_deepen())
    service.start_interview()
    return service


# --- "I don't know" ------------------------------------------------------------


@pytest.mark.parametrize(
    "answer",
    [
        "I don't know.",
        "Honestly I do not know how that works.",
        "No idea, sorry.",
        "Sorry, I haven't worked with vector quantization.",
        "I’m not familiar with that.",
        "pass",
        "Not sure.",
    ],
)
def test_dont_know_answers_are_recognised(answer):
    assert says_dont_know(answer)


@pytest.mark.parametrize(
    "answer",
    [
        "",
        "I chunked the notes into 500-token pieces and embedded them with MiniLM, then stored them in FAISS.",
        "I think it is cosine similarity but I'm not sure whether we normalised the vectors first or not.",
        "I don't know " + "the exact details but here is what I remember of the pipeline " * 3,
    ],
)
def test_real_attempts_are_not_dont_know(answer):
    assert not says_dont_know(answer)


def test_a_dont_know_that_still_demonstrates_a_concept_is_a_real_attempt():
    assert not is_dont_know("I don't know the exact number, but we used MiniLM.", _analysis())
    assert is_dont_know("I don't know.", _analysis(demonstrated_concepts=[]))


def test_a_dont_know_answer_is_incomplete_and_never_vague():
    analysis = _analysis(
        demonstrated_concepts=[],
        completeness="vague",
        evidence=["The answer is vague."],
        concept_evidence=[ConceptEvidence(concept="quantization", evidence=["Vaguely mentioned nothing."])],
        recommended_actions=["Clarify the vague answer"],
    )
    softened = as_dont_know(analysis)
    assert softened.completeness == "incomplete"
    assert "vague" not in softened.model_dump_json().lower()


def test_after_dont_know_the_next_question_moves_to_another_topic():
    service = _service(_analysis(demonstrated_concepts=[], completeness="vague", evidence=["Vague answer."]))
    opening = service.current_question

    question = service.submit_answer("I don't know.")

    assert question.intent in {"INVESTIGATE_CLAIM", "CHANGE_TOPIC"}
    assert question.target_concept != opening.target_concept
    assert service.last_decision.reasoning.startswith("The candidate said they did not know")
    for text in (service.last_answer_analysis.model_dump_json(), service.last_evaluation.model_dump_json(),
                 service.last_decision.model_dump_json()):
        assert "vague" not in text.lower()
    assert service.last_evaluation.completeness == "incomplete"


# --- Topic limit --------------------------------------------------------------


def test_at_most_two_questions_in_a_row_on_one_topic():
    service = _service()
    service.submit_answer("An answer about embeddings.")  # Q2: DEEPEN on the opening topic.
    assert service.current_question.intent == "DEEPEN"

    service.submit_answer("More about embeddings.")  # The brain wants a third: redirected.

    assert service.current_question.intent in {"INVESTIGATE_CLAIM", "CHANGE_TOPIC"}
    assert turn_rules.topic_run(service.asked_questions, service.candidate_profile) == 1


def test_no_three_questions_in_a_row_share_a_topic_over_a_whole_interview():
    service = _service()
    for number in range(9):
        service.submit_answer(f"Answer {number}.")
        assert turn_rules.topic_run(service.asked_questions, service.candidate_profile) <= 2


# --- Claims asked early -------------------------------------------------------


def test_two_claims_from_different_projects_are_asked_in_the_first_five_questions():
    service = _service()
    for number in range(4):
        service.submit_answer(f"Answer {number}.")

    first_five = service.asked_questions[:5]
    asked = [question.resume_claim_id for question in first_five if question.resume_claim_id]
    contexts = {claim.context for claim in CLAIMS if claim.identity in asked}
    assert len(asked) >= 2
    assert contexts == {"StudyBuddy RAG app", "LeafScan"}


def test_a_model_chosen_claim_id_is_ignored():
    service = _service()
    question = service.submit_answer("An answer.")
    assert question.intent == "DEEPEN"
    assert question.resume_claim_id is None


def test_claims_already_covered_need_no_redirect():
    asked = [
        GeneratedQuestion(question="q", target_concept="StudyBuddy RAG app", difficulty="easy",
                          intent="INVESTIGATE_CLAIM", resume_claim_id=CLAIMS[0].identity),
        GeneratedQuestion(question="q", target_concept="LeafScan", difficulty="easy",
                          intent="INVESTIGATE_CLAIM", resume_claim_id=CLAIMS[2].identity),
    ]
    assert turn_rules.claims_still_needed(asked, _profile()) == 0


def test_a_second_claim_from_the_same_project_does_not_count_while_another_project_is_left():
    asked = [
        GeneratedQuestion(question="q", target_concept="StudyBuddy RAG app", difficulty="easy",
                          intent="INVESTIGATE_CLAIM", resume_claim_id=CLAIMS[0].identity),
    ]
    same_project = InterviewDecision(
        action="INVESTIGATE_CLAIM", target_concept="StudyBuddy RAG app", reasoning="r", confidence="high",
        resume_claim_id=CLAIMS[1].identity,
    )
    other_project = same_project.model_copy(update={"resume_claim_id": CLAIMS[2].identity})
    assert not turn_rules.counts_toward_claims(same_project, asked, _profile())
    assert turn_rules.counts_toward_claims(other_project, asked, _profile())
    assert turn_rules.next_claim(asked, _profile(), avoid_topic="StudyBuddy RAG app") == CLAIMS[2]


def test_redirected_questions_test_the_claim_they_ask_about():
    service = _service()
    for number in range(4):
        service.submit_answer(f"Answer {number}.")
    tested = {claim.identity for claim in service.knowledge_state.claim_verifications if claim.tested}
    answered = {question.resume_claim_id for question in service.asked_questions[:-1] if question.resume_claim_id}
    assert answered and answered <= tested


def test_every_asked_question_is_recorded_in_order():
    service = _service()
    service.submit_answer("Answer.")
    assert [question.question for question in service.asked_questions] == [
        "Tell me about StudyBuddy RAG app.",
        "Tell me about embeddings.",
    ]


def test_a_skills_list_claim_is_not_a_project_while_a_project_claim_is_left():
    profile = _profile().model_copy(
        update={"claims": [*CLAIMS, Claim(claim_text="Kubernetes", category="technical", context="Skills",
                                          resume_evidence="Skills: Kubernetes.")]}
    )
    kubernetes = profile.claims[-1]
    assert turn_rules.claim_project_key(kubernetes, profile) is None
    assert turn_rules.claim_project_key(CLAIMS[2], profile) == "project:leafscan"
    asked = [
        GeneratedQuestion(question="q", target_concept="StudyBuddy RAG app", difficulty="easy",
                          intent="INVESTIGATE_CLAIM", resume_claim_id=CLAIMS[0].identity),
        GeneratedQuestion(question="q", target_concept="Kubernetes", difficulty="easy",
                          intent="INVESTIGATE_CLAIM", resume_claim_id=kubernetes.identity),
    ]
    # Two claims asked, but only one project: LeafScan is still needed.
    assert turn_rules.claims_still_needed(asked, profile) == 1


def test_the_analyzer_is_told_never_to_call_dont_know_vague():
    from app.ai.answer_intelligence.answer_analyzer import AnswerAnalyzer
    import inspect

    assert 'never describe that answer as vague' in inspect.getsource(AnswerAnalyzer)


def test_the_opening_question_is_a_project_claim():
    profile = _profile().model_copy(
        update={"claims": [Claim(claim_text="Python", category="technical", context="Skills", resume_evidence="Skills: Python."), *CLAIMS]}
    )
    assert turn_rules.opening_claim(profile) == CLAIMS[0]
    assert turn_rules.opening_claim(None) is None


def test_a_new_topic_is_one_the_interview_has_not_already_talked_about():
    asked = [GeneratedQuestion(question="q", target_concept="StudyBuddy RAG app", difficulty="easy",
                               intent="INVESTIGATE_CLAIM", resume_claim_id=CLAIMS[0].identity)]
    discussed = "I kept the chunks in a Python list and used LeafScan for photos."
    assert turn_rules.next_topic(asked, _profile(), avoid_topic="StudyBuddy RAG app", discussed=discussed) == "SQL"
    assert turn_rules.next_topic(asked, _profile(), avoid_topic="StudyBuddy RAG app") == "LeafScan"


def test_prompts_keep_claims_honest():
    import inspect

    from app.ai.assessment.generator import FinalAssessmentGenerator
    from app.ai.question_engine.generator import QuestionGenerator

    assert "Ask about that one claim only" in inspect.getsource(QuestionGenerator)
    assert 'imply that "all" of the candidate\'s resume claims were checked' in inspect.getsource(FinalAssessmentGenerator)


# --- Claims the question names --------------------------------------------------


def _named_profile() -> CandidateProfile:
    profile = _profile()
    profile.claims.append(_claim("Chunked 300 pages of PDF notes", "StudyBuddy RAG app"))
    return profile


def test_a_claim_the_question_names_directly_is_found():
    profile = _named_profile()
    question = "Walk me through how you chunked the 300 pages of PDF notes and why you used MiniLM."
    named = turn_rules.claims_named_in(question, profile)
    assert named == [profile.claims[-1].identity]


def test_a_passing_mention_does_not_name_a_claim():
    profile = _named_profile()
    assert turn_rules.claims_named_in("How did you store the PDF files?", profile) == []
    assert turn_rules.claims_named_in("Tell me about LeafScan.", profile) == []
    assert turn_rules.claims_named_in("Anything at all.", None) == []


def test_the_primary_claim_is_not_listed_twice():
    profile = _named_profile()
    primary = profile.claims[-1].identity
    question = "How did you chunk the 300 pages of PDF notes?"
    assert turn_rules.claims_named_in(question, profile, exclude=primary) == []


def test_every_claim_a_question_names_counts_as_tested():
    service = _service()
    profile = service.candidate_profile
    leaf = next(claim for claim in profile.claims if claim.claim_text.startswith("Trained a CNN"))

    def naming_question(**kwargs):
        return GeneratedQuestion(
            question="You trained a CNN for leaf disease: how did you pick the layers?",
            target_concept="CNN layers", difficulty=kwargs["difficulty"], intent="DEEPEN",
        )

    service.question_generator.generate_question = MagicMock(side_effect=naming_question)
    question = service.submit_answer("Answer.")
    assert question.resume_claim_id is None
    assert question.named_claim_ids == [leaf.identity]

    service.submit_answer("I picked three conv layers after trying two and four.")
    tested = {claim.identity for claim in service.knowledge_state.claim_verifications if claim.tested}
    assert leaf.identity in tested


def test_different_word_forms_still_name_a_claim():
    profile = _profile()
    profile.claims.append(_claim("Logged unanswered questions to PostgreSQL", "StudyBuddy RAG app"))
    question = "How does your app handle logging the unanswered questions into PostgreSQL?"
    assert turn_rules.claims_named_in(question, profile) == [profile.claims[-1].identity]


# --- Resolving the brain's claim text ---------------------------------------------


def test_a_claim_is_found_from_the_brains_own_wording():
    profile = _profile()
    leaf = profile.claims[2]
    assert turn_rules.claim_for_text("trained a CNN for leaf disease.", profile) is leaf
    assert turn_rules.claim_for_text('"Trained a CNN for leaf diseases"', profile) is leaf
    assert turn_rules.claim_for_text("The CNN they trained for leaf disease detection", profile) is leaf


def test_no_claim_is_guessed_from_a_loose_reference():
    profile = _profile()
    assert turn_rules.claim_for_text("Their experience with Kubernetes", profile) is None
    assert turn_rules.claim_for_text("the model", profile) is None
    assert turn_rules.claim_for_text("", profile) is None
    assert turn_rules.claim_for_text("Trained a CNN for leaf disease", None) is None


def test_a_reworded_claim_decision_still_marks_its_claim_asked_and_tested():
    service = _service()
    leaf = service.candidate_profile.claims[2]
    service.brain.reasoning_engine.decide_next_action = MagicMock(
        return_value=InterviewDecision(
            action="INVESTIGATE_CLAIM",
            target_concept="LeafScan",
            resume_claim_to_investigate="trained a CNN for leaf diseases.",
            reasoning="Check the LeafScan claim.",
            difficulty_direction="maintain",
            confidence="medium",
        )
    )
    question = service.submit_answer("Answer.")
    assert question.resume_claim_id == leaf.identity

    service.submit_answer("I trained a small CNN on 4 classes of leaf images.")
    tested = {claim.identity for claim in service.knowledge_state.claim_verifications if claim.tested}
    assert leaf.identity in tested


def test_the_analyzer_must_quote_claim_evidence_from_the_answer():
    from app.ai.answer_intelligence import answer_analyzer
    from app.schemas.answer import ResumeClaimRelationship

    source = open(answer_analyzer.__file__, encoding="utf-8").read()
    assert "copied word for word from the answer" in source
    description = ResumeClaimRelationship.model_fields["evidence"].description
    assert "quoted exactly" in description and "never resume text" in description


# --- A distinctive number names a claim ---------------------------------------------

DASHBOARD_CLAIM = "Built a multi-page dashboard on 15,886 job postings from about 6,000 companies"
DASHBOARD_QUESTION = (
    "Moving on to your Job Market Intelligence Dashboard project, could you walk me through how you "
    "structured the multi-page layout and what specific metrics or views you decided to include to help "
    "users explore the 15,886 job postings effectively?"
)


def _dashboard_profile() -> CandidateProfile:
    profile = _profile()
    profile.projects.append(Project(name="Job Market Intelligence Dashboard"))
    profile.claims.append(_claim(DASHBOARD_CLAIM, "Job Market Intelligence Dashboard"))
    return profile


def test_a_question_on_a_new_topic_that_names_a_claim_counts_it_as_asked_and_tested():
    """The real case: 7 of 11 words (64%) used to leave this claim "Not tested"."""
    service = _service()
    service.candidate_profile = _dashboard_profile()
    dashboard = service.candidate_profile.claims[-1]
    service.brain.reasoning_engine.decide_next_action = MagicMock(
        return_value=InterviewDecision(
            action="CHANGE_TOPIC",
            target_concept="Job Market Intelligence Dashboard",
            next_topic="Job Market Intelligence Dashboard",
            reasoning="Move to another project.",
            difficulty_direction="maintain",
            confidence="medium",
        )
    )
    service.question_generator.generate_question = MagicMock(
        side_effect=lambda **kwargs: GeneratedQuestion(
            question=DASHBOARD_QUESTION,
            target_concept="Job Market Intelligence Dashboard",
            difficulty=kwargs["difficulty"],
            intent=kwargs["decision"].action,
        )
    )

    question = service.submit_answer("Answer.")
    assert question.question == DASHBOARD_QUESTION
    assert dashboard.identity in [question.resume_claim_id, *question.named_claim_ids]

    service.submit_answer("I built it in Streamlit with one home page and five analysis pages.")
    verification = next(
        claim for claim in service.knowledge_state.claim_verifications if claim.identity == dashboard.identity
    )
    assert verification.tested is True


def test_a_shared_common_number_or_general_words_do_not_name_the_claim():
    profile = _dashboard_profile()
    dashboard = profile.claims[-1].identity
    for question in (
        "How would your API handle 6,000 requests a minute?",
        "What would you put on a dashboard for job postings?",
        "Which companies posted the most jobs on your multi-page dashboard?",
        "What does the number 15,886 refer to?",
        "In 2024, how many companies did you track?",
    ):
        assert dashboard not in turn_rules.claims_named_in(question, profile), question


def test_numbers_with_thousands_separators_are_one_number():
    assert "15886" in turn_rules._content_words("15,886 job postings")
    assert not turn_rules._distinctive_number("6000")
    assert not turn_rules._distinctive_number("2024")
    assert not turn_rules._distinctive_number("92")
    assert turn_rules._distinctive_number("15886")
