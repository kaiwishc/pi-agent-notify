# Changelog

All notable changes to this project will be documented in this file.

## [0.1.0] - 2026-07-26

### Added

- Cross-platform desktop notifications, terminal BEL alerts, and optional Discord or generic HTTP webhooks.
- Concise, scene-specific notification text with a consistent `Pi` application identity.
- Notification Center retention across macOS, Windows, and Linux by avoiding automatic expiry.
- Notifications for completed tasks, questions, permission requests, and errors.
- Global and trusted-project configuration support.
- `/notify` commands for status, configuration reload, enable/disable, and channel testing.

### Changed

- Renamed the project, package, extension ID, configuration paths, environment variables, and user-facing identifiers to `pi-agent-notify`.
