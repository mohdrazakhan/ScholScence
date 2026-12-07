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
  if (!['PGRST202', '42883'].includes(error.code)) throw error;
  const result = await client.from('schools').update(fallback).eq('id', schoolId).select('*').single();
  if (result.error) throw result.error;
  if (result.data?.id !== schoolId) throw new Error('The school profile was not saved.');
  return normalizeSchoolProfile(result.data);
}
