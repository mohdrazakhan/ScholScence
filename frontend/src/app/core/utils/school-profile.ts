/** Expand legacy profile metadata while keeping database branding authoritative. */
export function normalizeSchoolProfile(record: any): any {
  if (!record) return null;
  let legacy: any = {};
  if (typeof record.address_line2 === 'string' && record.address_line2.startsWith('{')) {
    try { legacy = JSON.parse(record.address_line2); } catch {}
  }
  const metadata = record.metadata && typeof record.metadata === 'object' ? record.metadata : {};
  const logo = record.logo_url !== undefined ? record.logo_url : record.logoUrl ?? null;
  return {
    ...record, ...legacy, ...metadata,
    id: record.id, name: record.name, code: record.code,
    logo_url: logo, logoUrl: logo,
  };
}

/** Only a missing RPC permits the RLS-protected compatibility update. */
export async function persistSchoolProfile(client: any, schoolId: string, profile: any, fallback: any): Promise<any> {
  const { data, error } = await client.rpc('update_school_profile', {
    p_school_data: { ...profile, id: schoolId, school_id: schoolId },
  });
  if (!error) {
    if (data?.success !== true || data?.school?.id !== schoolId) {
      throw new Error('The school profile save was not confirmed. Please try again.');
    }
    return normalizeSchoolProfile(data.school);
  }
  if (error.code !== 'PGRST202') throw error;

  // Older deployments may lack columns that ship with the profile RPC.
  const current = await client.from('schools').select('*').eq('id', schoolId).single();
  if (current.error) throw current.error;
  if (current.data?.id !== schoolId || !Object.prototype.hasOwnProperty.call(current.data, 'logo_url')) {
    throw new Error('The school logo column is unavailable. The school profile database migration is required.');
  }

  const supported = Object.fromEntries(Object.entries(fallback).filter(([key]) => Object.prototype.hasOwnProperty.call(current.data, key)));
  const missingProfileFields = Object.keys(fallback).some(key => !Object.prototype.hasOwnProperty.call(current.data, key));
  const result = await client.from('schools').update(supported).eq('id', schoolId).select('*').single();
  if (result.error) throw result.error;
  if (result.data?.id !== schoolId) throw new Error('The school profile was not saved.');
  return { ...normalizeSchoolProfile(result.data), missingProfileFields };
}
