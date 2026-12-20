// Resolve failures explicitly so event handlers can safely ignore the result,
// while dependent actions only continue after a confirmed save and refresh.
export async function saveAndRefreshConfig(
  save: () => Promise<unknown>,
  refresh: () => Promise<unknown>,
  reportError: (error: unknown) => Promise<void>
): Promise<boolean> {
  let saved = false
  try {
    await save()
    saved = true
  } catch (error) {
    await reportError(error)
  }
  try {
    await refresh()
  } catch (error) {
    await reportError(error)
    return false
  }
  return saved
}
