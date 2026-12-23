import styles from "./usage.module.css";

/** What happens to an uploaded resume, shown before the file is chosen. */
export default function PrivacyNotice() {
  return (
    <p className={styles.privacy}>
      <strong>Your resume is processed by Google Gemini</strong> to build your profile and your interview
      questions. Leave out sensitive details you don&apos;t need to share, such as ID numbers, your home
      address or date of birth. You can delete your resume and its interviews at any time from your
      dashboard.
    </p>
  );
}
