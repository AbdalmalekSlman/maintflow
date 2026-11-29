'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Wrench, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import type { PlantRole } from '@/lib/permissions'
import { activeWorkspaceModule, roleLabel, workspaceModules } from './navigation'
import { WorkspaceIcon } from './WorkspaceIcon'

type Profile = { name: string; role: PlantRole; passwordChangeRequired: boolean }
const WorkspaceProfile = createContext<Profile | null>(null)

export function useWorkspaceProfile() {
  return useContext(WorkspaceProfile)
}

function Brand() {
  return (
    <span className="workspace-brand" translate="no">
      <span className="workspace-brand-mark"><Wrench size={19} strokeWidth={2.2} aria-hidden="true" /></span>
      <span className="workspace-brand-name">MaintFlow</span>
    </span>
  )
}

export function WorkspaceShell({ profile, children }: { profile: Profile; children: ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const previousPath = useRef(pathname)
  const main = useRef<HTMLElement>(null)
  const drawer = useRef<HTMLDialogElement>(null)
  const drawerId = useId()
  const drawerTitle = useId()
  const desktopNavId = useId()
  const [collapsed, setCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const locked = profile.passwordChangeRequired
  const modules = locked ? [] : workspaceModules(profile.role)
  const active = locked ? undefined : activeWorkspaceModule(pathname, profile.role)
  const accountActive = pathname === '/dashboard/account'
  const orderDetail = active?.icon === 'workOrders' && pathname !== active.href
  const current = accountActive ? 'My Account' : active?.label ?? 'MaintFlow'

  useEffect(() => {
    if (previousPath.current === pathname) return
    previousPath.current = pathname
    drawer.current?.close()
    main.current?.focus({ preventScroll: true })
  }, [pathname])

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 64rem)')
    const onResize = () => { if (desktop.matches) drawer.current?.close() }
    desktop.addEventListener('change', onResize)
    return () => desktop.removeEventListener('change', onResize)
  }, [])

  async function signOut() {
    if (signingOut) return
    setSignOutError(false)
    setSigningOut(true)
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
      router.replace('/')
      router.refresh()
    } catch {
      setSignOutError(true)
      setSigningOut(false)
    }
  }

  function menu(isDrawer: boolean) {
    const groupLabels = { workspace: 'Workspace', administration: 'Administration' }
    return (
      <nav id={isDrawer ? undefined : desktopNavId} aria-label={isDrawer ? 'Mobile navigation' : 'Main navigation'} className="workspace-nav">
        {(['workspace', 'administration'] as const).map((group) => {
          const items = modules.filter((module) => module.group === group)
          if (!items.length) return null
          return (
            <div key={group} className="workspace-nav-group">
              <p>{groupLabels[group]}</p>
              <ul>
                {items.map((module) => (
                  <li key={module.href}>
                    <Link href={module.href} aria-current={active?.href === module.href ? (orderDetail ? 'location' : 'page') : undefined}
                      onClick={isDrawer ? () => drawer.current?.close() : undefined}
                      aria-label={collapsed && !isDrawer ? module.label : undefined}
                      title={collapsed && !isDrawer ? module.label : undefined}>
                      <WorkspaceIcon name={module.icon} size={19} />
                      <span>{module.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </nav>
    )
  }

  const initials = profile.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()

  return (
    <WorkspaceProfile.Provider value={profile}>
    <div className="workspace" data-collapsed={collapsed} data-locked={locked}>
      <a href="#workspace-main" className="workspace-skip">Skip to main content</a>
      {!locked && (
        <aside className="workspace-sidebar">
          <Link href="/dashboard" className="workspace-brand-link" aria-label="MaintFlow dashboard"><Brand /></Link>
          {menu(false)}
        </aside>
      )}
      <div className="workspace-body">
        <header className="workspace-header">
          <div className="workspace-header-location">
            {!locked && (
              <>
                <button type="button" className="workspace-icon-button workspace-menu-button" aria-label="Open navigation"
                  aria-haspopup="dialog" aria-expanded={drawerOpen} aria-controls={drawerId}
                  onClick={() => { drawer.current?.showModal(); setDrawerOpen(true) }}>
                  <Menu size={21} aria-hidden="true" />
                </button>
                <button type="button" className="workspace-icon-button workspace-collapse-button"
                  aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                  title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                  aria-expanded={!collapsed} aria-controls={desktopNavId}
                  onClick={() => setCollapsed(!collapsed)}>
                  {collapsed ? <PanelLeftOpen size={19} aria-hidden="true" /> : <PanelLeftClose size={19} aria-hidden="true" />}
                </button>
              </>
            )}
            {locked ? <Brand /> : (
              <nav aria-label="Breadcrumb" className="workspace-breadcrumb">
                <ol>
                  {orderDetail ? (
                    <>
                      <li><Link href="/dashboard/work-orders">Work Orders</Link></li>
                      <li><ChevronRight size={15} aria-hidden="true" /><span aria-current="page">Order details</span></li>
                    </>
                  ) : <li><span aria-current="page">{current}</span></li>}
                </ol>
              </nav>
            )}
          </div>
          <div className="workspace-session">
            <Link className="workspace-profile" href="/dashboard/account" title="My account"
              aria-current={accountActive ? 'page' : undefined}>
              <span className="workspace-avatar" aria-hidden="true">{initials || <WorkspaceIcon name="account" size={16} />}</span>
              <span className="workspace-profile-text"><strong>{profile.name}</strong><small>{roleLabel[profile.role]}</small></span>
            </Link>
            <button type="button" className="workspace-icon-button" aria-label="Sign out" title="Sign out" disabled={signingOut}
              onClick={() => void signOut()}><LogOut size={19} aria-hidden="true" /></button>
          </div>
        </header>
        {signOutError && <p role="alert" className="workspace-session-error">Unable to sign out. Try again.</p>}
        <main id="workspace-main" className="workspace-main" ref={main} tabIndex={-1}>{children}</main>
      </div>
      {!locked && (
        <dialog ref={drawer} id={drawerId} className="workspace-drawer" aria-labelledby={drawerTitle}
          onClose={() => setDrawerOpen(false)}
          onClick={(event) => { if (event.target === event.currentTarget) drawer.current?.close() }}>
          <div className="workspace-drawer-content">
            <div className="workspace-drawer-head">
              <div id={drawerTitle}><Brand /><span className="sr-only"> navigation</span></div>
              <button type="button" className="workspace-icon-button" aria-label="Close navigation"
                onClick={() => drawer.current?.close()}><X size={21} aria-hidden="true" /></button>
            </div>
            {menu(true)}
          </div>
        </dialog>
      )}
    </div>
    </WorkspaceProfile.Provider>
  )
}
