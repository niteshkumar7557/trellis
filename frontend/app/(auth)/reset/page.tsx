import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetForm } from "./ResetForm";

export const metadata: Metadata = { title: "Set a new password · Trellis" };

// The admin's one-time link lands here: /reset?token=… (backend-design.md §4, "Forgotten
// passwords").
//
// The form reads the token in the BROWSER (useSearchParams), not on the server. CloudFront
// sends only the `_rsc` query string on to the server (docs/aws.md §4: other query strings
// stay out of the cache key so a token is never stored at the edge), so a server
// component saw no token and every reset link said "This link is incomplete" (found
// 29 Nov 2026). Suspense is what Next needs around useSearchParams on a page it renders
// ahead of time; the fallback is nothing, for the moment before the script runs.
export default function ResetPage() {
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  );
}
