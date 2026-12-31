# ADR 0022: Motion Layer and Palette Keyboard Behaviour

- Status: Accepted (2026-12-31, Gather 0.3.6)
- Extends: ADR 0021 (its visual rules are unchanged)

## Context

ADR 0021 specified a 120ms hover transition, but almost no selector implemented it, and every overlay appeared in a single frame. The quick-open palette also had two functional gaps: arrow-key selection could leave the visible part of the list, and `Enter` was handled while an IME was still composing.

## Decision

- Three tokens own all UI motion: `--dur-hover` (120ms), `--dur-enter` (160ms), `--ease-out`.
- Hover feedback animates colours only. Overlays enter with opacity plus at most 6px of translation. No scaling: `MenuHost` measures itself on mount, and a scale would skew its viewport clamping.
- Overlays close immediately. Exit animations would delay focus restoration.
- Keyboard selection in the palette has no transition, so held arrow keys do not smear.
- The PDF canvas and scroll position are never animated.
- `prefers-reduced-motion` continues to neutralise everything through the existing global rule.
- The palette highlights matched terms, scrolls the selected row into view and ignores keys while composing.

## Consequences

New components should reuse the tokens instead of hard-coding durations.
