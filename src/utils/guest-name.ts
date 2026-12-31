/** 零打名稱的前綴；序號由呼叫端接在後面（docs/registration.md「Guest 命名規則」）。 */
export function guestPrefix(name: string, isSeasonMember: boolean): string {
  return isSeasonMember ? `${name}的朋友` : name;
}
