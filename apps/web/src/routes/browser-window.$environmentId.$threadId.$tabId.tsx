import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { PreviewWindowPage } from "../components/preview/separateWindow/PreviewWindowPage";

export const Route = createFileRoute("/browser-window/$environmentId/$threadId/$tabId")({
  validateSearch: (search: Record<string, unknown>): { url?: string } =>
    typeof search.url === "string" ? { url: search.url } : {},
  beforeLoad: ({ context }) => {
    const { status } = context.authGateState;
    if (status !== "authenticated" && status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: function PreviewWindowRoute() {
    const { environmentId, threadId, tabId } = Route.useParams();
    const { url } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <PreviewWindowPage
        key={tabId}
        threadRef={scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId))}
        tabId={tabId}
        initialUrl={url ?? null}
        onPopup={(popupTabId) =>
          void navigate({ params: { environmentId, threadId, tabId: popupTabId }, search: {} })
        }
      />
    );
  },
});
