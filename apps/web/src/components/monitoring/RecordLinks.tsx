/**
 * apps/web/src/components/monitoring/RecordLinks.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-7.1. Moved out of the Data checks page so the Retention review opens records the same way.
 * [PURPOSE]: The list of records behind a count, each a link to where it can be fixed.
 */
import Link from 'next/link'
import type { ApiIntegritySample } from '@shared/types/api'

function hrefOf(sample: ApiIntegritySample): string {
  if (sample.entity === 'academicYear') return '/settings?section=academic-policy'
  return sample.entity === 'student' ? `/students/${sample.id}` : `/applications/${sample.id}`
}

export function RecordLinks({ samples }: { samples: ApiIntegritySample[] }) {
  return (
    <ul>
      {samples.map((sample, index) => (
        <li key={`${sample.entity}-${sample.id}-${index}`}>
          <Link href={hrefOf(sample)} className="app-action flex min-h-11 items-center text-sm">
            {sample.label ?? (sample.entity === 'application' ? 'Open application' : 'Open student')}
          </Link>
        </li>
      ))}
    </ul>
  )
}
