"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Icon } from "@/components/ui";
import { MAX_RESUME_LABEL, MAX_RESUME_PAGES } from "@/services/resume/upload-checks";

import styles from "./resume.module.css";

interface ResumeDropzoneProps {
  onSelect: (file: File) => void;
  /** Called with a message when a drop can't be used (e.g. several files). */
  onReject: (message: string) => void;
  disabled?: boolean;
}

/**
 * Drag-and-drop or choose a PDF. The real control is a native file input: it
 * is visually hidden but keyboard-focusable, so Tab reaches it, Enter or Space
 * opens the system picker, and the zone shows the focus ring. Pointer users
 * can drop a file or click anywhere in the zone.
 */
export function ResumeDropzone({ onSelect, onReject, disabled = false }: ResumeDropzoneProps) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);

  // A file dropped just outside the zone would make the browser open the PDF
  // and throw this page away. Swallow stray drops while the zone is on screen.
  useEffect(() => {
    const swallow = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
      }
    };
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, []);

  const hasFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");

  const handleDragEnter = (event: React.DragEvent) => {
    if (disabled || !hasFiles(event)) {
      return;
    }
    event.preventDefault();
    depth.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: React.DragEvent) => {
    if (disabled || !hasFiles(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = () => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) {
      setDragging(false);
    }
  };

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    depth.current = 0;
    setDragging(false);
    if (disabled) {
      return;
    }
    const files = event.dataTransfer.files;
    if (files.length > 1) {
      onReject("Drop one file at a time: your resume as a single PDF.");
      return;
    }
    if (files.length === 1) {
      onSelect(files[0]);
    }
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again (after fixing it) still fires.
    event.target.value = "";
    if (file) {
      onSelect(file);
    }
  };

  return (
    <div
      className={styles.dropzone}
      data-dragging={dragging || undefined}
      data-disabled={disabled || undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={(event) => {
        // The label already opens the picker; only forward clicks elsewhere.
        if (!disabled && !(event.target as HTMLElement).closest("label, input")) {
          inputRef.current?.click();
        }
      }}
    >
      <Icon name="upload" size={28} className={styles.dropzoneIcon} />
      <p className={styles.dropzoneTitle}>
        {dragging ? (
          "Drop your resume to upload it"
        ) : (
          <>
            Drag your resume here, or{" "}
            <label htmlFor={inputId} className={styles.dropzoneBrowse}>
              choose a file
            </label>
          </>
        )}
      </p>
      <p id={hintId} className={styles.dropzoneHint}>
        PDF only, up to {MAX_RESUME_LABEL} and {MAX_RESUME_PAGES} pages. Use a PDF exported from your editor: scanned images
        can&apos;t be read.
      </p>
      <input
        ref={inputRef}
        id={inputId}
        className="visually-hidden"
        type="file"
        accept="application/pdf,.pdf"
        aria-describedby={hintId}
        aria-label="Choose your resume (PDF)"
        disabled={disabled}
        onChange={handleChange}
      />
    </div>
  );
}
