# Changelog

All notable changes to this project will be documented in this file.

## [0.2.1] - 2026-07-27

### Fixed

- Improved delivery reliability for IP-based webhooks by using a pinned dispatcher.

## [0.2.0] - 2026-07-26

### Added

- Terminal-native notifications via OSC protocols for iTerm2, Kitty, Ghostty, WezTerm, Otty, and tmux passthrough.
- Optional focus-aware delivery that sends notifications only when the terminal is unfocused.
- Otty integration detection to avoid duplicate lifecycle notifications, plus a macOS sound fallback.

### Changed

- Terminal notifications are now enabled by default; desktop notifications are disabled by default.
- Replaced the legacy `bell` channel with `terminal` and migrated existing bell settings to the version 4 configuration format.

### Fixed

- Prevented a duplicate idle notification after a completed question tool call.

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
