export const NATIVE_DATA_CONFLICT = 'This change would remove table-only data. Remove the affected table cells, links or project shares first.';
export function isNativeDataConflict(error: unknown) {
  return (error as {code?: string}|null)?.code === 'CB001';
}
export const nativeDataConflictResponse = () => Response.json({error:NATIVE_DATA_CONFLICT},{status:409,headers:{'Cache-Control':'no-store'}});
