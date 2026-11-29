'use client'

import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { PageHeading } from './_components/PageHeading'
import { useWorkspaceProfile } from './_components/WorkspaceShell'
import { workspaceModules } from './_components/navigation'
import { WorkspaceIcon } from './_components/WorkspaceIcon'

export default function DashboardPage() {
  const profile = useWorkspaceProfile()
  if (!profile || profile.passwordChangeRequired) return null

  const destinations = workspaceModules(profile.role).filter(({ href }) => href !== '/dashboard')

  return (
    <div className="module-stack">
      <PageHeading title="Dashboard" description={`Welcome, ${profile.name}. Choose a module to get started.`} />
      {(['workspace', 'administration'] as const).map((group) => {
        const items = destinations.filter((module) => module.group === group)
        if (!items.length) return null
        return (
          <section key={group} className="workspace-module-section" aria-labelledby={`modules-${group}`}>
            <h2 id={`modules-${group}`}>{group === 'workspace' ? 'Maintenance workspace' : 'Administration'}</h2>
            <div className="workspace-module-grid">
              {items.map((module) => (
                <Link href={module.href} key={module.href} className="workspace-module-card">
                  <div className="workspace-module-card-icons">
                    <span><WorkspaceIcon name={module.icon} size={21} /></span>
                    <ArrowRight aria-hidden="true" size={18} />
                  </div>
                  <h3>{module.label}</h3>
                  <p>{module.description}</p>
                </Link>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
