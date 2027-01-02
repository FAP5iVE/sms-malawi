/**
 * PrivacyRetention.test.tsx
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-7.2 (manifest row 6A-27, Part 5 Appendix A).
 * [PURPOSE]: The notice states the retention periods the owner approved.
 */
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/shared/PublicPageLayout', () => ({
  PublicPageLayout: ({ children }: { children: React.ReactNode }) => children,
}))

import PrivacyPolicyPage from '../page'

describe('Privacy notice, how long we keep information', () => {
  it('states each period', () => {
    const { container } = render(<PrivacyPolicyPage />)
    const flat = (container.querySelector('#how-long-we-keep-your-information')?.textContent ?? '').replace(/\s+/g, ' ')
    for (const phrase of [
      'kept permanently',
      'for 2 years after they leave or graduate',
      'unless fees remain owing',
      '12 months after our decision, then anonymised',
      'deleted 2 years later',
      'as our accounting and legal obligations require',
    ]) expect(flat).toContain(phrase)
  })
})
