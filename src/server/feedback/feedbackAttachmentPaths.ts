/** The address the admin panel shows a report's file at (#515). */
export function feedbackAttachmentPath(reportId: string, attachmentId: string): string {
  return `/admin/feedback/${encodeURIComponent(reportId)}/attachments/${encodeURIComponent(attachmentId)}`;
}
