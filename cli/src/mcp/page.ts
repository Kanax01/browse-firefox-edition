import { Effect } from "effect"
import { PageSnapshotResponse } from "../relay/schema.ts"
import { registerMcpTools } from "./registry.ts"
import { objectSchema } from "./schema.ts"

// The Firefox-native page driver has no CDP to relay, so its reads and input are their own tools. `page_snapshot` is
// the read that replaces a screenshot: the actionable elements with their accessible names, which are also what the
// driver's click-by-label matches, so an agent can find something and then act on it by name.
registerMcpTools({
  order: 330,
  build: (ctx) => [
    {
      name: "page_snapshot",
      description:
        "List a tab's actionable elements (buttons, links, inputs, anything with a role or accessible name) with their accessible name, role, viewport position and size, plus disabled/editable/input state. Use it instead of a screenshot when you need to find something on the page: the names it returns are the labels the Firefox driver's click-by-label matches, so no coordinates are needed. Only elements inside the viewport are listed. This is the page driver's read (Firefox); on a Chrome-backed session use the CDP/Playwright tools instead.",
      inputSchema: objectSchema({
        tabId: {
          type: "integer",
          description: "Tab id to read; omit for the active tab.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 400,
          description: "How many elements to list (default 120).",
        },
      }),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: true,
      outputSchema: PageSnapshotResponse,
      handle: (input) => {
        const args = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
        const tabId = typeof args.tabId === "number" ? args.tabId : undefined
        const limit = typeof args.limit === "number" ? args.limit : undefined
        return ctx.relay
          .pageDrive({
            action: "snapshot",
            ...(tabId === undefined ? {} : { tabId }),
            ...(limit === undefined ? {} : { limit }),
          })
          .pipe(Effect.map((result) => result.result ?? {}))
      },
    },
  ],
})
