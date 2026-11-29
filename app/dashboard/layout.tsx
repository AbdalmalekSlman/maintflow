import { Suspense, type ReactNode } from 'react'
import { getWorkspaceProfile } from './_components/profile'
import { WorkspaceShell } from './_components/WorkspaceShell'
import './workspace.css'

async function VerifiedWorkspace({ children }: { children: ReactNode }) {
  const profile = await getWorkspaceProfile()
  if (!profile) {
    return <main className="workspace-loading" role="alert">Unable to verify your account. Reload and try again.</main>
  }

  return <WorkspaceShell profile={profile}>{children}</WorkspaceShell>
}

export default function DashboardLayout({ children }: LayoutProps<'/dashboard'>) {
  return (
    <Suspense fallback={<main className="workspace-loading" aria-busy="true">Loading workspace…</main>}>
      <VerifiedWorkspace>{children}</VerifiedWorkspace>
    </Suspense>
  )
}
