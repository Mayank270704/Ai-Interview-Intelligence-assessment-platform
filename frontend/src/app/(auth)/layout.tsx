import { Inter, Montserrat, Sora } from "next/font/google";

import styles from "./auth.module.css";

/* Sora: the logo and headings. Inter: everything else. Montserrat only sets the
   resume line on the login page; Verdana (the question) is a system font. */
const sora = Sora({ subsets: ["latin"], weight: ["600", "700"], variable: "--font-auth-display" });
const inter = Inter({ subsets: ["latin"], variable: "--font-auth-text" });
const montserrat = Montserrat({ subsets: ["latin"], weight: ["500", "600"], variable: "--font-auth-resume" });

/**
 * Login and signup: a white form side and a dark example side, full height.
 * The site header steps aside on these routes (see components/shell/routes.ts);
 * the skip link and the server wake-up banner, from the root layout, stay.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <main className={`${styles.page} ${sora.variable} ${inter.variable} ${montserrat.variable}`}>{children}</main>;
}
