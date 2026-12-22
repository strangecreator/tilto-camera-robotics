// Only the signed deployment identifies an earlier default. Preserve user-selected servers and feeds.
export function migrateServer(saved, { server, previousServer }) {
  if (!previousServer || !server || saved?.server !== previousServer || saved.deploymentServer === server) return saved

  const next = { ...saved, server, deploymentServer: server }
  if (saved.feed === previousServer + '/updates/') next.feed = ''
  return next
}
