import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PermissionForwardingWatcher } from "../src/permission-forwarding-watcher.ts";

function requestPath(root: string, sessionId: string, requestId: string): string {
	return join(root, "sessions", encodeURIComponent(sessionId), "requests", `${requestId}.json`);
}

function writeRequest(root: string, sessionId: string, requestId: string, targetSessionId = sessionId): string {
	const path = requestPath(root, sessionId, requestId);
	mkdirSync(join(root, "sessions", encodeURIComponent(sessionId), "requests"), { recursive: true });
	mkdirSync(join(root, "sessions", encodeURIComponent(sessionId), "responses"), { recursive: true });
	writeFileSync(path, JSON.stringify({
		id: requestId,
		createdAt: Date.now(),
		requesterSessionId: "requester",
		targetSessionId,
		requesterAgentName: "Builder",
		message: "Approve",
	}), "utf-8");
	return path;
}

test("watcher only reports current-session, fresh, unresolved requests", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-forwarding-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeRequest(root, "session-1", "valid");
	writeRequest(root, "session-1", "foreign", "session-2");
	const requests: string[] = [];
	const watcher = new PermissionForwardingWatcher({
		permissionForwardingRootDir: root,
		onRequest: (event) => requests.push(event.requestId),
		onResolve: () => {},
	});
	watcher.startWatching({ enabled: true, targetSessionId: "session-1" });
	assert.deepEqual(requests, ["valid"]);
	watcher.stop();
});

test("removing a request resolves it and allows the same id later", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-forwarding-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = writeRequest(root, "session-1", "retry");
	const requests: string[] = [];
	const resolutions: string[] = [];
	const watcher = new PermissionForwardingWatcher({
		permissionForwardingRootDir: root,
		onRequest: (event) => requests.push(event.requestId),
		onResolve: (event) => resolutions.push(event.requestId),
	});
	watcher.startWatching({ enabled: true, targetSessionId: "session-1" });
	rmSync(path);
	watcher.startWatching({ enabled: true, targetSessionId: "session-1" });
	writeRequest(root, "session-1", "retry");
	watcher.startWatching({ enabled: true, targetSessionId: "session-1" });
	assert.deepEqual(requests, ["retry", "retry"]);
	assert.deepEqual(resolutions, ["retry"]);
	watcher.stop();
});
