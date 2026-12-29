/**
 * apps/web/test/setup.ts — unit test setup.
 * Registers @testing-library/jest-dom matchers (toBeInTheDocument, etc.) for
 * the jsdom-based component tests.
 */
import '@testing-library/jest-dom/vitest'

// jsdom has no layout, so it lacks scrollIntoView; ModuleTabs keeps the open tab in view with it.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= () => {}
