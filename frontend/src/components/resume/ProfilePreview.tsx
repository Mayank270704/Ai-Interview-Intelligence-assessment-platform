import type { ReactNode } from "react";

import { EvidenceQuote } from "@/components/ui";
import type { CandidateProfile, Experience } from "@/services/api/types";
import { groupTechnologies, safeLink } from "@/services/resume/profile-view";

import styles from "./resume.module.css";

/*
 * The profile exactly as the API extracted it. Nothing is inferred or filled
 * in: a missing field is left out, and an empty section says so, so gaps in the
 * extraction are visible to the candidate instead of hidden.
 */

function Section({
  id,
  title,
  count,
  intro,
  emptyText,
  isEmpty,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  intro?: ReactNode;
  emptyText: string;
  isEmpty: boolean;
  children: ReactNode;
}) {
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h3 id={id} className={styles.sectionTitle}>
        {title}
        {count !== undefined && count > 0 && <span className={styles.count}> ({count})</span>}
      </h3>
      {intro && <p className={styles.sectionIntro}>{intro}</p>}
      {isEmpty ? <p className={styles.empty}>{emptyText}</p> : children}
    </section>
  );
}

/** Dates exactly as written in the resume; nothing like "Present" is assumed. */
function dateRange(start: string | null, end: string | null): string | null {
  if (start && end) {
    return `${start} – ${end}`;
  }
  if (start) {
    return `From ${start}`;
  }
  if (end) {
    return `Until ${end}`;
  }
  return null;
}

function ExperienceItem({ item }: { item: Experience }) {
  const dates = dateRange(item.start_date, item.end_date);
  return (
    <li className={styles.entry}>
      <div className={styles.entryHead}>
        <h4>{item.position}</h4>
        {dates && <p className={styles.meta}>{dates}</p>}
      </div>
      <p className={styles.org}>{item.company}</p>
      {item.description && <p className={styles.entryBody}>{item.description}</p>}
    </li>
  );
}

export function ProfilePreview({ profile, headingId }: { profile: CandidateProfile; headingId: string }) {
  const { identity } = profile;
  const certifications = profile.certifications ?? [];
  const techGroups = groupTechnologies(profile.technologies);
  const techCount = techGroups.reduce((total, [, names]) => total + names.length, 0);
  const contact = [
    { label: "Email", value: identity.email },
    { label: "Phone", value: identity.phone },
    { label: "Location", value: identity.location },
  ].filter((row): row is { label: string; value: string } => Boolean(row.value));

  return (
    <article className={styles.profile} aria-labelledby={headingId}>
      <header className={styles.identity}>
        <h2 id={headingId} tabIndex={-1} className={styles.name}>
          {identity.full_name ?? "Name not found in your resume"}
        </h2>
        {contact.length > 0 && (
          <dl className={styles.contact}>
            {contact.map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {profile.professional_summary && <p className={styles.summary}>{profile.professional_summary}</p>}
      </header>

      <div className={styles.columns}>
        <div className={styles.main}>
          <Section
            id="profile-claims"
            title="Claims the interview can ask about"
            count={profile.claims.length}
            intro="Specific statements found in your resume, each shown with the text it came from."
            isEmpty={profile.claims.length === 0}
            emptyText="No specific claims were found in your resume."
          >
            <ol className={styles.claims}>
              {profile.claims.map((claim, index) => (
                <li key={claim.claim_id ?? `${index}-${claim.claim_text}`} className={styles.claim}>
                  <div className={styles.claimHead}>
                    <p className={styles.claimText}>{claim.claim_text}</p>
                    {claim.category && <span className="token">{claim.category}</span>}
                  </div>
                  <EvidenceQuote>{claim.resume_evidence}</EvidenceQuote>
                  {claim.context && <p className={styles.meta}>{claim.context}</p>}
                </li>
              ))}
            </ol>
          </Section>

          <Section
            id="profile-experience"
            title="Experience"
            count={profile.experience.length}
            isEmpty={profile.experience.length === 0}
            emptyText="No work experience was found in your resume."
          >
            <ul className={styles.entries}>
              {profile.experience.map((item, index) => (
                <ExperienceItem key={`${item.company}-${item.position}-${index}`} item={item} />
              ))}
            </ul>
          </Section>

          <Section
            id="profile-projects"
            title="Projects"
            count={profile.projects.length}
            isEmpty={profile.projects.length === 0}
            emptyText="No projects were found in your resume."
          >
            <ul className={styles.entries}>
              {profile.projects.map((project, index) => (
                <li key={`${project.name}-${index}`} className={styles.entry}>
                  <h4>{project.name}</h4>
                  {project.description && <p className={styles.entryBody}>{project.description}</p>}
                  {project.technologies && project.technologies.length > 0 && (
                    <ul className="token-list" aria-label={`Technologies used in ${project.name}`}>
                      {project.technologies.map((tech) => (
                        <li key={tech} className="token">
                          {tech}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          <Section
            id="profile-education"
            title="Education"
            count={profile.education.length}
            isEmpty={profile.education.length === 0}
            emptyText="No education was found in your resume."
          >
            <ul className={styles.entries}>
              {profile.education.map((item, index) => {
                const qualification = [item.degree, item.field_of_study].filter(Boolean).join(", ");
                return (
                  <li key={`${item.institution}-${index}`} className={styles.entry}>
                    <div className={styles.entryHead}>
                      <h4>{item.institution}</h4>
                      {item.end_date && <p className={styles.meta}>{item.end_date}</p>}
                    </div>
                    {qualification && <p className={styles.org}>{qualification}</p>}
                  </li>
                );
              })}
            </ul>
          </Section>

          <Section
            id="profile-certifications"
            title="Certifications"
            count={certifications.length}
            isEmpty={certifications.length === 0}
            emptyText="No certifications were found in your resume."
          >
            <ul className={styles.entries}>
              {certifications.map((item, index) => {
                const link = safeLink(item.url);
                return (
                  <li key={`${item.name}-${index}`} className={styles.entry}>
                    <div className={styles.entryHead}>
                      <h4>{item.name}</h4>
                      {item.date && <p className={styles.meta}>{item.date}</p>}
                    </div>
                    {item.issuer && <p className={styles.org}>{item.issuer}</p>}
                    {link && (
                      <p className={styles.meta}>
                        <a href={link} target="_blank" rel="noopener noreferrer">
                          Verification link
                        </a>
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </Section>
        </div>

        <aside className={styles.side} aria-label="Skills and technologies">
          <Section
            id="profile-skills"
            title="Skills"
            count={profile.skills.length}
            isEmpty={profile.skills.length === 0}
            emptyText="No skills were found in your resume."
          >
            <ul className="token-list">
              {profile.skills.map((skill, index) => (
                <li key={`${skill.name}-${index}`} className="token">
                  {skill.name}
                  {skill.proficiency && <span className={styles.proficiency}>{skill.proficiency}</span>}
                </li>
              ))}
            </ul>
          </Section>

          <Section
            id="profile-technologies"
            title="Technologies"
            count={techCount}
            isEmpty={techCount === 0}
            emptyText="No technologies were found in your resume."
          >
            <div className={styles.techGroups}>
              {techGroups.map(([category, names]) => (
                <div key={category}>
                  <h4 className={styles.groupTitle}>{category}</h4>
                  <ul className="token-list">
                    {names.map((name, index) => (
                      <li key={`${name}-${index}`} className="token">
                        {name}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>

          {profile.languages.length > 0 && (
            <Section
              id="profile-languages"
              title="Languages"
              count={profile.languages.length}
              isEmpty={false}
              emptyText=""
            >
              <ul className="token-list">
                {profile.languages.map((language, index) => (
                  <li key={`${language}-${index}`} className="token">
                    {language}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </aside>
      </div>
    </article>
  );
}
