import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import "../src/mcp.ts"
import { buildRegisteredMcpTools, createMcpToolContext } from "../src/mcp/registry.ts"
import type * as RelayClient from "../src/relay/client.ts"
import { FakeExtension, startRelay, stopRelay } from "./relay-harness.ts"
import { mcpStdio } from "./support/mcp-stdio.ts"

// page_snapshot is the Firefox page driver's read: the actionable elements with the accessible names its
// click-by-label matches. It reaches agents through the MCP server, so both the tool's mapping and the whole
// MCP -> relay -> extension path are covered here.

const home = fs.mkdtempSync(path.join(os.tmpdir(), "browse-page-snapshot-"))
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

const elements = [
  { tag: "button", role: "button", name: "Bold (Ctrl+B)", x: 10, y: 20, w: 30, h: 30 },
  { tag: "input", name: "Search the menus (Alt+/)", x: 40, y: 20, w: 200, h: 30, editable: true, input: "text" },
]

describe("page_snapshot", () => {
  test("maps its arguments onto the page driver's snapshot action", async () => {
    const calls: Record<string, unknown>[] = []
    const relay = {
      pageDrive: (request: Record<string, unknown>) => {
        calls.push(request)
        return Effect.succeed({
          tabId: 7,
          result: { url: "https://example.com/", title: "Example", shown: elements.length, elements },
        })
      },
    } as unknown as RelayClient.Interface
    const ctx = createMcpToolContext({ relay, currentSession: { id: "test", established: false }, packageRoot: home })
    const tool = buildRegisteredMcpTools(ctx).find((candidate) => candidate.name === "page_snapshot")
    expect(tool).toBeDefined()
    expect(tool?.readOnly).toBe(true)

    expect(await Effect.runPromise(tool!.handle({ limit: 50 }))).toMatchObject({ shown: 2, elements })
    expect(calls[0]).toEqual({ action: "snapshot", limit: 50 })

    // No tabId means the active tab, and nothing else is invented.
    await Effect.runPromise(tool!.handle({}))
    expect(calls[1]).toEqual({ action: "snapshot" })

    await Effect.runPromise(tool!.handle({ tabId: 12 }))
    expect(calls[2]).toEqual({ action: "snapshot", tabId: 12 })
  })

  test("is served over MCP and answers with the extension's elements", async () => {
    const relay = await startRelay(home)
    const extension = new FakeExtension(home, relay.port)
      .on("page.snapshot", (command) => ({
        url: "https://example.com/",
        title: "Example",
        viewport: { width: 1280, height: 720 },
        shown: 1,
        elements: [{ tag: "button", role: "button", name: "Install Impeccable", x: 930, y: 237, w: 197, h: 44 }],
        requestLimit: command.params?.limit,
      }))
    expect(await extension.pair()).toBe(true)
    const mcp = mcpStdio({ home, port: relay.port })
    try {
      await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "opencode", version: "0" },
      })
      mcp.notify("notifications/initialized")

      const listed = await mcp.request("tools/list", {})
      const names = ((listed.result?.tools ?? []) as { name: string }[]).map((tool) => tool.name)
      expect(names).toContain("page_snapshot")

      const reply = await mcp.request("tools/call", { name: "page_snapshot", arguments: { limit: 5 } })
      expect(reply.result?.isError, JSON.stringify(reply)).toBe(false)
      const snapshot = reply.result?.structuredContent as {
        title?: string
        shown?: number
        elements?: { name: string; x: number; y: number }[]
      }
      expect(snapshot.title).toBe("Example")
      expect(snapshot.shown).toBe(1)
      expect(snapshot.elements?.[0]).toMatchObject({ name: "Install Impeccable", x: 930, y: 237 })
      expect(extension.commands.find((command) => command.method === "page.snapshot")?.params).toMatchObject({ limit: 5 })
    } finally {
      mcp.close()
      await stopRelay(relay.child)
    }
  }, 30_000)

  test("a tab id nobody owns says unknown tab, not a disconnected extension", async () => {
    const relay = await startRelay(home)
    const extension = new FakeExtension(home, relay.port).on("page.snapshot", () => ({ shown: 0, elements: [] }))
    expect(await extension.pair()).toBe(true)
    const mcp = mcpStdio({ home, port: relay.port })
    try {
      await mcp.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "opencode", version: "0" },
      })
      mcp.notify("notifications/initialized")
      const reply = await mcp.request("tools/call", { name: "page_snapshot", arguments: { tabId: 999 } })
      expect(reply.result?.isError).toBe(true)
      expect(JSON.stringify(reply.result)).toContain("Unknown tab: 999")
      expect(JSON.stringify(reply.result)).not.toContain("extension is not connected")
    } finally {
      mcp.close()
      await stopRelay(relay.child)
    }
  }, 30_000)
})
