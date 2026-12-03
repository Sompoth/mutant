/** Shared display policy for player handles, nicknames and user-created rooms. */
export function restrictedName(raw: string) {
  const compact = raw
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('0', 'o')
    .replaceAll('1', 'i')
    .replaceAll('3', 'e')
    .replaceAll('4', 'a')
    .replaceAll('5', 's')
    .replace(/[^a-z]/g, '')
  return /admin|moderator|supportteam|staff|playmutant|mutantio|official|system|fuck|shit|nigg|nazi|fagg/.test(
    compact,
  )
}
