/**
 * apps/web/src/components/students/record/CareTab.tsx
 *
 * [CHANGE TYPE]: NEW FILE
 * [PLAN]: Student 360 SIS-6.4 and 6.6 (rows 6A-22, 6A-25).
 * [PURPOSE]: Support needs at a glance, the welfare record and the cases. Mounted only when the Care tab is open, so
 *   welfare information is read (and the read recorded) only when someone asks to see it. Never printed.
 */
'use client'

import { CasesCard } from '@/components/cases/StudentCases'
import { FactList, type FactRow } from '@/components/students/FactList'
import { placementDay } from '@/components/students/ClassHistoryCard'
import { SectionError, SectionLoading, sectionHeading } from '@/components/students/record/SectionState'
import { WelfareCard } from '@/components/students/WelfareCard'
import { useStudentCare } from '@/hooks/useStudents'
import { usePermissions } from '@/hooks/usePermissions'
import { SUPPORT_NEED_LABELS } from '@shared/constants/malawi/demographics'

type CaseStudent = React.ComponentProps<typeof CasesCard>['student']

function Summary({ studentId }: { studentId: string }) {
  const { data, isLoading, refetch } = useStudentCare(studentId)

  if (isLoading) return <SectionLoading label="Loading the care summary" />
  if (!data) return <SectionError message="The care summary could not be loaded." onRetry={() => void refetch()} />

  const welfare = data.welfare
  const rows: FactRow[] = [
    ...(welfare
      ? ([
          ['Special needs', welfare.supportNeeds.map((n) => SUPPORT_NEED_LABELS[n]).join(', ') || 'None recorded'],
          ['Medical alert', welfare.hasMedicalAlert ? 'Yes' : 'No'],
          ['Vulnerable', welfare.isVulnerable ? 'Yes' : 'No'],
          ['Welfare last reviewed', welfare.reviewedAt ? placementDay(welfare.reviewedAt) : null],
        ] satisfies FactRow[])
      : []),
    ['Open cases', String(data.cases.open)],
    ['Closed cases', String(data.cases.closed)],
  ]

  return (
    <section>
      <h2 className={sectionHeading}>Summary</h2>
      <FactList rows={rows} />
    </section>
  )
}

export function CareTab({ student, canOpen }: { student: CaseStudent; canOpen: boolean }) {
  const { can } = usePermissions()
  return (
    <div className="space-y-6 print:hidden [&>*+*]:border-t [&>*+*]:border-base [&>*+*]:pt-6">
      <Summary studentId={student.id} />
      {can('student.viewWelfare') && <WelfareCard studentId={student.id} canEdit={can('student.editWelfare')} />}
      <CasesCard student={student} canOpen={canOpen} />
    </div>
  )
}
