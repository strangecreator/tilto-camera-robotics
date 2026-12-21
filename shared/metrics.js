// The counters are cumulative within one peer. Missing fields mean this browser
// did not report the measurement, which is different from a measured zero.
export function mediaMetrics(report, publishing) {
  const values = [...report.values()]
  const direction = publishing ? 'outbound-rtp' : 'inbound-rtp'
  const track = (kind) => values.find((item) => item.type === direction && item.kind === kind && !item.isRemote)
  const video = track('video')
  const audio = track('audio')
  const source = report.get(video?.mediaSourceId) || values.find((item) => item.type === 'media-source' && item.kind === 'video')
  const remote = (item) => (publishing ? report.get(item?.remoteId) : item)
  const received = remote(video)

  const transport = values.find((item) => item.type === 'transport' && item.selectedCandidatePairId)
  const pair = report.get(transport?.selectedCandidatePairId)
  const protocol = report.get(pair?.localCandidateId)?.protocol
  const quality = ['none', 'bandwidth', 'cpu', 'other'].indexOf(video?.qualityLimitationReason)

  return {
    width: video?.frameWidth ?? source?.width,
    height: video?.frameHeight ?? source?.height,
    captured: source?.frames,
    fps: video?.framesPerSecond,
    encoded: video?.framesEncoded,
    sent: video?.framesSent,
    received: video?.framesReceived,
    decoded: video?.framesDecoded,
    dropped: video?.framesDropped,
    frozen: video?.freezeCount,
    keyframes: video?.keyFramesDecoded ?? video?.keyFramesEncoded,
    packets: video?.packetsReceived ?? video?.packetsSent,
    lost: received?.packetsLost,
    bytes: video?.bytesReceived ?? video?.bytesSent,
    audioPackets: audio?.packetsReceived ?? audio?.packetsSent,
    audioLost: remote(audio)?.packetsLost,
    audioBytes: audio?.bytesReceived ?? audio?.bytesSent,
    audioSamples: audio?.totalSamplesReceived,
    jitter: received?.jitter * 1000,
    rtt: (pair?.currentRoundTripTime ?? received?.roundTripTime) * 1000,
    transport: protocol === 'udp' ? 1 : protocol === 'tcp' ? 2 : undefined,
    quality: quality < 0 ? undefined : quality,
    nacks: video?.nackCount,
    plis: video?.pliCount
  }
}
