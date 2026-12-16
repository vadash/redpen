interface RedpenSwipeInfo {
  extra?: {
    redpen?: import('../src/core/types.js').HistoryRecord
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
    redpen?: import('../src/core/types.js').HistoryRecord
    [key: string]: unknown
  }
}

interface RedpenExtensionSettings {
  enabled?: boolean
  threshold?: number
  maxCutFraction?: number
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
  customPrototypes?: import('../src/core/types.js').CustomPrototype[]
  ignoredKeys?: string[]
  ignoreMap?: import('../src/core/types.js').IgnoreMap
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
      ignore?: import('../src/core/types.js').IgnoreMap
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
