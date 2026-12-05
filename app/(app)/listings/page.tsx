import View from "./view";

// Signed-in pages render only once the session is known (AppShell shows a
// loading state until then), so there is no instant static shell to validate.
export const instant = false;

export default function Page() {
  return <View />;
}
