import { WorkspacePageLoading } from "@/app/workspace-page-frame";

/**
 * Shown in the frame from the click until the page is ready (#578). It belongs to the frame's
 * layout, which every page shares, so the browser already has it: no page needs one of its own, and
 * links prefetch no more than they did.
 */
export default WorkspacePageLoading;
