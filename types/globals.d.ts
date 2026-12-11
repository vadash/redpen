interface RedpenWhyHit {
  text: string
  source: string
  entry?: string
  lemma?: string
  pack?: string
  repeatFrom?: number
}

interface RedpenScorchWhy {
  hits: RedpenWhyHit[]
  verdict: 'partial' | 'whole'
  guards: string[]
  fraction?: number
  keptPieces?: number
  keptContent?: number
}

interface RedpenIgnoreEntry {
  gone: boolean
  ts: number
}

interface RedpenCut {
  kind: string
  score?: number
  removed: string
  span: [number, number]
  why?: RedpenScorchWhy
}

interface RedpenHistoryRecord {
  original: string
  result: string
  cuts: RedpenCut[]
  spans: [number, number][]
  fingerprint?: string
}

interface RedpenSwipeInfo {
  extra?: {
    redpen?: RedpenHistoryRecord
    [key: string]: unknown
  }
}

interface RedpenChatMessage {
  mes: string
  is_user?: boolean
  is_system?: boolean
  swipes?: string[]
  swipe_id?: number
  swipe_info?: RedpenSwipeInfo[]
  extra?: {
    redpen?: RedpenHistoryRecord
    [key: string]: unknown
  }
}

interface RedpenExtensionSettings {
  enabled?: boolean
  threshold?: number
  maxCutFraction?: number
  cutSentences?: boolean
  cutTails?: boolean
  scorchFallback?: number
  useDefaultWords?: boolean
  customWords?: string
  /** Legacy single-wall list; migrated once by the settings loader. */
  words?: string
  /** Legacy effective opaque list; migrated once by the settings loader. */
  opaqueTags?: string
  scorchOpaque?: boolean
  packClerical?: boolean
  packLegal?: boolean
  packCounting?: boolean
  packQuips?: boolean
  packMelodrama?: boolean
  packBody?: boolean
  packErotica?: boolean
  ignoredKeys?: string[]
  ignoreMap?: Record<string, RedpenIgnoreEntry>
  useDefaultOpaqueTags?: boolean
  customOpaqueTags?: string
  [key: string]: unknown
}

interface RedpenPopupButton {
  text: string
  result?: number | null
}

interface RedpenPopupOptions {
  wide?: boolean
  large?: boolean
  allowVerticalScrolling?: boolean
  okButton?: string
  cancelButton?: string
  customButtons?: RedpenPopupButton[]
}

interface SillyTavernContext {
  extensionSettings: Record<string, RedpenExtensionSettings | undefined>
  getRequestHeaders: () => Record<string, string>
  saveSettingsDebounced: () => void
  saveChat: () => Promise<void>
  updateMessageBlock: (id: number, message: RedpenChatMessage) => void
  callGenericPopup: (
    content: string,
    type: number,
    inputValue?: string,
    options?: RedpenPopupOptions,
  ) => Promise<number | null>
  POPUP_TYPE: {
    TEXT: number
    CONFIRM: number
  }
  POPUP_RESULT: {
    AFFIRMATIVE: number
    NEGATIVE: number
    CANCELLED: null
    CUSTOM1: number
  }
  chat: RedpenChatMessage[]
  chatMetadata?: {
    redpen?: {
      dismissed?: string[]
      adopted?: string[]
      ignore?: Record<string, RedpenIgnoreEntry>
    }
    [key: string]: unknown
  }
  eventSource: {
    on: (event: string, listener: (...args: unknown[]) => void) => void
  }
  eventTypes: {
    MESSAGE_RECEIVED: string
    CHARACTER_MESSAGE_RENDERED: string
    USER_MESSAGE_RENDERED: string
    MORE_MESSAGES_LOADED: string
    MESSAGE_SWIPED: string
    MESSAGE_UPDATED: string
    MESSAGE_EDITED: string
    CHAT_CHANGED: string
  }
}

interface SillyTavernHost {
  getContext: () => SillyTavernContext
}

interface ToastrHost {
  info: (message: string, title?: string) => void
  error: (message: string, title?: string) => void
}

interface GlobalThis {
  SillyTavern: SillyTavernHost
  toastr: ToastrHost | undefined
}
