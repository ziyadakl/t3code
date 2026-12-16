// Fork feature (CUSTOM.md, "Context window meter on mobile"): Thread settings runs its own
// navigator, so its Context window section learns the thread from this wrapper's route.
import type { ComponentProps } from "react";

import { useThreadSelection } from "../../state/use-thread-selection";
import { ContextMeterThreadProvider } from "./ContextMeter";
import { ExistingThreadSettingsRouteScreen } from "./ThreadSettingsSheet";

export function ThreadSettingsWithContextMeterRouteScreen(
  props: ComponentProps<typeof ExistingThreadSettingsRouteScreen>,
) {
  const { selectedThreadDetailRef } = useThreadSelection();
  return (
    <ContextMeterThreadProvider thread={selectedThreadDetailRef}>
      <ExistingThreadSettingsRouteScreen {...props} />
    </ContextMeterThreadProvider>
  );
}
