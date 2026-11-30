import type { ModelMessage } from 'ai'

// AI SDK 7 requires system instructions to be separate from conversation history.
export function toAiSdkPrompt(messages: ModelMessage[]) {
  const instructions = messages.filter((message) => message.role === 'system')
  return {
    ...(instructions.length > 0 ? { instructions } : {}),
    messages: messages.filter((message) => message.role !== 'system'),
  }
}
