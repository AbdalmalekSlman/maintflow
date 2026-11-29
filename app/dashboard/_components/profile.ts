import { cache } from 'react'
import { redirect } from 'next/navigation'
import { connection } from 'next/server'
import type { PlantRole } from '@/lib/permissions'
import { createClient } from '@/utils/supabase/server'

export const getWorkspaceProfile = cache(async () => {
  await connection()
  const client = await createClient()
  const { data: { user }, error: authError } = await client.auth.getUser()
  if (authError || !user) redirect('/')

  const { data, error } = await client.from('users')
    .select('full_name, role, must_change_password')
    .eq('id', user.id)
    .single()

  if (error || !data) return null
  return { name: data.full_name as string, role: data.role as PlantRole, passwordChangeRequired: data.must_change_password === true }
})
