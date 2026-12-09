interface RedpenChatMessage {
  mes: string
  is_user?: boolean
  is_system?: boolean
  swipes?: string[]
  swipe_id?: number
}

interface RedpenExtensionSettings {
  enabled?: boolean
  notify?: boolean
  threshold?: number
  maxCutFraction?: number
  cutSentences?: boolean
  cutTails?: boolean
  scorchFallback?: number
  words?: string
  opaqueTags?: string
  [key: string]: unknown
}

interface SillyTavernContext {
  extensionSettings: Record<string, RedpenExtensionSettings | undefined>
  getRequestHeaders(): Record<string, string>
  saveSettingsDebounced(): void
  saveChat(): Promise<void>
  updateMessageBlock(id: number, message: RedpenChatMessage): void
  chat: RedpenChatMessage[]
  eventSource: {
    on(event: string, listener: (...args: unknown[]) => void): void
  }
  eventTypes: {
    MESSAGE_RECEIVED: string
  }
}

interface SillyTavernHost {
  getContext(): SillyTavernContext
}

interface ToastrHost {
  info(message: string, title?: string): void
}

declare var SillyTavern: SillyTavernHost
declare var toastr: ToastrHost | undefined
