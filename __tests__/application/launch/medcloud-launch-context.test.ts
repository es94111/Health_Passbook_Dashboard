import {
  isMedcloudAutoLaunchUrl,
  MEDCLOUD_AUTO_LAUNCH_URL,
  parseMedcloudLaunchContext,
} from '@/src/application/launch/medcloud-launch-context'

const message = { source: 'medcloud2-extension', type: 'MEDIPRISMA_LAUNCH_CONTEXT', version: 1, messageId: 'message-1' }

it('accepts only the exact unattended launch URL', () => {
  expect(isMedcloudAutoLaunchUrl(MEDCLOUD_AUTO_LAUNCH_URL)).toBe(true)
  for (const url of [
    'https://mediprisma.tw/app/', `${MEDCLOUD_AUTO_LAUNCH_URL}&medcloud2=auto`, `${MEDCLOUD_AUTO_LAUNCH_URL}&site=vghtpe`,
    `${MEDCLOUD_AUTO_LAUNCH_URL}&ws=OPD-12`, `${MEDCLOUD_AUTO_LAUNCH_URL}#x`, 'https://mediprisma.tw/app/?medcloud2=yes',
    'https://mediprisma.tw/other/?medcloud2=auto', 'https://evil.example/app/?medcloud2=auto', 'not a url',
  ]) expect(isMedcloudAutoLaunchUrl(url)).toBe(false)
})

it('accepts a plain launch message and refuses hospital routing or credentials', () => {
  expect(parseMedcloudLaunchContext(message)).toEqual({ messageId: 'message-1' })
  for (const bad of [
    null, [], { ...message, source: 'other' }, { ...message, version: 2 }, { ...message, messageId: '' },
    { ...message, messageId: 'x'.repeat(129) }, { ...message, site: 'vghtpe' }, { ...message, credential: 'a256gcm.v1.x' },
  ]) expect(parseMedcloudLaunchContext(bad)).toBeNull()
})
