import { handleEvent, methodNotAllowed } from "@/lib/event";

// Always return the public window using the current server time.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return handleEvent();
}

const notAllowed = (): Response => methodNotAllowed("GET");
export { notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE };
