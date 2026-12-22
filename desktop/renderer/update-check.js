// Older launchers send wrapped Electron errors across the bridge, without a separate error code.
export function updateIssue(error, installing = false) {
  const reason = String(error?.message ?? error)
    .replace(/^Error invoking remote method 'updates:(?:check|install)':\s*/, '')
    .replace(/^(?:Error|TypeError):\s*/, '')
  const http = reason.match(/^The update server returned HTTP (\d{3})\.$/)?.[1]

  if (error?.name === 'TimeoutError' || /^(TimeoutError:|The operation was aborted due to timeout|Connect Timeout Error)/i.test(reason)) {
    const message = installing ? 'Download timed out. Try Update again.' : 'Update server timed out. Try checking again.'
    return { message, retry: !installing }
  }

  if (/^(fetch failed|terminated|socket hang up|ECONNRESET|ETIMEDOUT)$/i.test(reason)) {
    return { message: 'Couldn’t reach the update server. Check your connection.', retry: !installing }
  }

  if (http) {
    const retry = !installing && ['408', '500', '502', '503', '504'].includes(http)
    const message = http === '404' ? 'Update unavailable. Check the update directory.' : 'Update server returned HTTP ' + http + '.'
    return { message, retry }
  }

  if (reason === 'This release requires a new Tilto desktop installer.') return { message: 'Download the latest Receiver installer.' }
  if (/signature|checksum|signed release|metadata|different Tilto app|allowed size/.test(reason)) return { message: 'Couldn’t verify this release. Check the update directory.' }

  return { message: installing ? 'Installation failed. Check for updates again.' : 'Update check failed. Check the update directory.' }
}

export async function checkRelease(request, current, onRetry) {
  try {
    return await request()
  } catch (error) {
    if (!current() || !updateIssue(error).retry) throw error
  }

  onRetry()
  await new Promise(resolve => setTimeout(resolve, 1000))

  // Changing the feed starts a new check and invalidates the launcher's previous offer.
  if (current()) return request()
}
