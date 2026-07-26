import assert from "node:assert/strict";
import test from "node:test";

import { isOttyIntegrationActive } from "../src/otty-integration.ts";

test("detects Otty only when its Pi integration extension is installed", () => {
	const expectedPath = "/agent/extensions/otty-integration.ts";
	assert.equal(isOttyIntegrationActive(
		{ TERM_PROGRAM: "otty", PI_CODING_AGENT_DIR: "/agent" },
		(path) => path === expectedPath,
	), true);
	assert.equal(isOttyIntegrationActive(
		{ TERM_PROGRAM: "otty", PI_CODING_AGENT_DIR: "/agent" },
		() => false,
	), false);
	assert.equal(isOttyIntegrationActive(
		{ TERM_PROGRAM: "iTerm.app", PI_CODING_AGENT_DIR: "/agent" },
		() => true,
	), false);
});

test("detects alternate Otty environment markers", () => {
	const integrationExists = () => true;
	assert.equal(isOttyIntegrationActive({ CW_TERM: "Otty" }, integrationExists), true);
	assert.equal(isOttyIntegrationActive({ OTTY_PANE_ID: "pane-1" }, integrationExists), true);
});
