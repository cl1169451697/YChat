import { useEffect, useMemo, useState } from 'react'
import {
  API_PRESETS,
  type ApiDraft,
  type ApiMutation,
  type ApiPreset,
  type ApiProtocol,
  type ApiTest,
  type ApiView,
  type CreateApi,
} from '@shared/contracts'
import { formatApiTestError, formatErrorCode } from '@renderer/lib/format'
import type { YxinClient } from '@renderer/lib/yxin-client'
import {
  CheckIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  LockSmallIcon,
} from './Icons'

type PresetCardId = ApiPreset | 'siliconflow'

type PresetCardDef = {
  id: PresetCardId
  contractPreset: ApiPreset
  title: string
  subtitle: string
  apiBase: string
  apiProtocol: ApiProtocol
  loopbackOnly: boolean
  defaultLabel: string
  modelPlaceholder: string
  quickModels: readonly string[]
}

export const API_PRESET_CARDS: readonly PresetCardDef[] = [
  {
    id: 'openai',
    contractPreset: 'openai',
    title: 'OpenAI',
    subtitle: 'GPT 系列',
    apiBase: API_PRESETS.openai.apiBase,
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: 'OpenAI',
    modelPlaceholder: '输入模型名，例如 gpt-4o',
    quickModels: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
  },
  {
    id: 'deepseek',
    contractPreset: 'deepseek',
    title: 'DeepSeek',
    subtitle: '深度求索',
    apiBase: API_PRESETS.deepseek.apiBase,
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: 'DeepSeek',
    modelPlaceholder: '输入模型名，例如 deepseek-chat',
    quickModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'anthropic',
    contractPreset: 'anthropic',
    title: 'Anthropic',
    subtitle: 'Claude',
    apiBase: API_PRESETS.anthropic.apiBase,
    apiProtocol: 'anthropic',
    loopbackOnly: false,
    defaultLabel: 'Anthropic',
    modelPlaceholder: '输入模型名，例如 claude-sonnet-4-5',
    quickModels: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
  },
  {
    id: 'google-gemini',
    contractPreset: 'google-gemini',
    title: 'Google Gemini',
    subtitle: 'Gemini',
    apiBase: API_PRESETS['google-gemini'].apiBase,
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: 'Google Gemini',
    modelPlaceholder: '输入模型名，例如 gemini-2.5-pro',
    quickModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  },
  {
    id: 'openrouter',
    contractPreset: 'openrouter',
    title: 'OpenRouter',
    subtitle: '多模型聚合',
    apiBase: API_PRESETS.openrouter.apiBase,
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: 'OpenRouter',
    modelPlaceholder: '例如 anthropic/claude-sonnet-4',
    quickModels: ['anthropic/claude-sonnet-4', 'openai/gpt-4o'],
  },
  {
    id: 'siliconflow',
    contractPreset: 'custom',
    title: '硅基流动',
    subtitle: '兼容接口',
    apiBase: 'https://api.siliconflow.cn/v1',
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: '硅基流动',
    modelPlaceholder: '例如 deepseek-ai/DeepSeek-V3',
    quickModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
  },
  {
    id: 'ollama',
    contractPreset: 'ollama',
    title: '本地 Ollama',
    subtitle: '免 Key',
    apiBase: API_PRESETS.ollama.apiBase,
    apiProtocol: 'openai-compatible',
    loopbackOnly: true,
    defaultLabel: '本地 Ollama',
    modelPlaceholder: '例如 qwen2.5-coder:7b',
    quickModels: ['qwen2.5-coder:7b', 'llama3.2', 'deepseek-r1:8b'],
  },
  {
    id: 'custom',
    contractPreset: 'custom',
    title: '自定义接口',
    subtitle: '兼容地址',
    apiBase: '',
    apiProtocol: 'openai-compatible',
    loopbackOnly: false,
    defaultLabel: '自定义 API',
    modelPlaceholder: '输入任意模型名',
    quickModels: [],
  },
] as const

function isLoopbackUrl(url: string): boolean {
  return /^http:\/\/(?:127\.0\.0\.1|localhost):[1-9]\d{0,4}(?:\/|$)/i.test(url.trim())
}

function detectInitialCard(editing?: ApiView | null): PresetCardId {
  if (!editing) return 'deepseek'
  if (editing.apiPreset === 'custom' && editing.apiBase.includes('siliconflow.cn')) {
    return 'siliconflow'
  }
  return editing.apiPreset
}

type TestFeedback =
  | { tone: 'ok'; text: string }
  | { tone: 'skipped'; text: string }
  | { tone: 'error'; text: string }

type ApiEndpointModalProps = {
  client: YxinClient
  editingEndpoint?: ApiView | null
  onClose: () => void
  onSaved: (endpoint: ApiView, mode: 'create' | 'update') => Promise<void> | void
  onTestSaved?: (endpoint: ApiView) => Promise<string | undefined>
  onCreateContactForEndpoint?: (endpoint: ApiView) => void
}

export function ApiEndpointModal({
  client,
  editingEndpoint = null,
  onClose,
  onSaved,
  onTestSaved,
  onCreateContactForEndpoint,
}: ApiEndpointModalProps) {
  const isEdit = Boolean(editingEndpoint)
  const initialCardId = detectInitialCard(editingEndpoint)
  const initialCard = API_PRESET_CARDS.find((c) => c.id === initialCardId) ?? API_PRESET_CARDS[1]!

  const [cardId, setCardId] = useState<PresetCardId>(initialCardId)
  const [apiPreset, setApiPreset] = useState<ApiPreset>(
    editingEndpoint?.apiPreset ?? initialCard.contractPreset,
  )
  const [apiProtocol, setApiProtocol] = useState<ApiProtocol>(
    editingEndpoint?.apiProtocol ?? initialCard.apiProtocol,
  )
  const [apiBase, setApiBase] = useState<string>(editingEndpoint?.apiBase ?? initialCard.apiBase)
  const [urlExpanded, setUrlExpanded] = useState<boolean>(
    isEdit || initialCard.id === 'ollama' || initialCard.id === 'custom' || initialCard.id === 'siliconflow',
  )
  const [label, setLabel] = useState<string>(editingEndpoint?.label ?? initialCard.defaultLabel)
  const [model, setModel] = useState<string>(editingEndpoint?.model ?? '')
  // Strictly ephemeral draft key; cleared on preset/url/protocol change, save, cancel, or unmount
  const [apiKeyDraft, setApiKeyDraft] = useState<string>('')
  const [showKeyTemporarily, setShowKeyTemporarily] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [savedFeedback, setSavedFeedback] = useState<string>()
  const [createdEndpoint, setCreatedEndpoint] = useState<ApiView | null>(null)

  // Always wipe in-memory key draft on unmount
  useEffect(() => {
    return () => {
      setApiKeyDraft('')
    }
  }, [])

  const activeCard = useMemo(
    () => API_PRESET_CARDS.find((c) => c.id === cardId) ?? API_PRESET_CARDS[7]!,
    [cardId],
  )

  const isLocalLoopback =
    apiPreset === 'ollama' ||
    (apiPreset === 'custom' && apiProtocol === 'openai-compatible' && isLoopbackUrl(apiBase))

  const access: 'https-key' | 'loopback-none' = isLocalLoopback ? 'loopback-none' : 'https-key'

  const editChangedDestination =
    isEdit &&
    editingEndpoint !== null &&
    (editingEndpoint.apiBase !== apiBase.trim() ||
      editingEndpoint.apiProtocol !== apiProtocol ||
      editingEndpoint.access !== access)

  const canKeepExistingKey =
    isEdit &&
    editingEndpoint !== null &&
    editingEndpoint.access === 'https-key' &&
    editingEndpoint.hasKey &&
    !editChangedDestination

  const selectPresetCard = (card: PresetCardDef) => {
    setCardId(card.id)
    setApiPreset(card.contractPreset)
    setApiProtocol(card.apiProtocol)
    setApiBase(card.apiBase)
    setUrlExpanded(card.id === 'ollama' || card.id === 'custom' || card.id === 'siliconflow')
    setLabel(card.defaultLabel)
    // Clear draft key when switching presets (architecture §4.1)
    setApiKeyDraft('')
    setShowKeyTemporarily(false)
    setTestFeedback(null)
    setFormError(null)
  }

  const handleApiBaseChange = (nextUrl: string) => {
    setApiBase(nextUrl)
    setTestFeedback(null)
    setFormError(null)
    // Changing a cloud preset URL automatically switches to custom and clears draft key (ui-spec §2.2)
    if (
      apiPreset !== 'custom' &&
      apiPreset !== 'ollama' &&
      nextUrl.trim() !== API_PRESETS[apiPreset].apiBase
    ) {
      setApiPreset('custom')
      setCardId('custom')
      setApiKeyDraft('')
      setShowKeyTemporarily(false)
    }
  }

  const handleProtocolChange = (nextProtocol: ApiProtocol) => {
    setApiProtocol(nextProtocol)
    setApiKeyDraft('')
    setShowKeyTemporarily(false)
    setTestFeedback(null)
    setFormError(null)
  }

  const buildDraftPayload = (): { draft: ApiDraft } | { error: string } => {
    const trimmedLabel = label.trim()
    const trimmedBase = apiBase.trim()
    const trimmedModel = model.trim()
    const trimmedKey = apiKeyDraft.trim()

    if (!trimmedBase) {
      return { error: '请填写接口地址' }
    }
    if (!trimmedModel) {
      return { error: '请填写或点选模型名称' }
    }
    if (/\s/.test(trimmedModel)) {
      return { error: '模型名称不能包含空格' }
    }
    if (!trimmedLabel) {
      return { error: '请填写服务备注名' }
    }

    if (access === 'loopback-none') {
      const localDraft: CreateApi = {
        label: trimmedLabel,
        apiBase: trimmedBase,
        model: trimmedModel,
        apiPreset: apiPreset === 'ollama' ? 'ollama' : 'custom',
        apiProtocol: 'openai-compatible',
        access: 'loopback-none',
        secret: { op: 'none' },
      }
      return { draft: localDraft }
    }

    // Cloud HTTPS + Key
    if (!trimmedKey && !canKeepExistingKey) {
      return {
        error: editChangedDestination
          ? '修改接口地址或协议后，请重新粘贴 API Key'
          : '请粘贴 API Key',
      }
    }
    if (trimmedKey && trimmedKey.length < 12) {
      return { error: 'API Key 长度过短，请核对后重新粘贴' }
    }

    const effectivePreset: ApiPreset =
      apiPreset !== 'custom' &&
      apiPreset !== 'ollama' &&
      trimmedBase === API_PRESETS[apiPreset].apiBase &&
      apiProtocol === API_PRESETS[apiPreset].apiProtocol
        ? apiPreset
        : 'custom'

    const cloudBase =
      effectivePreset === 'anthropic'
        ? {
            label: trimmedLabel,
            apiBase: trimmedBase,
            model: trimmedModel,
            apiPreset: 'anthropic' as const,
            apiProtocol: 'anthropic' as const,
            access: 'https-key' as const,
          }
        : effectivePreset === 'custom'
          ? {
              label: trimmedLabel,
              apiBase: trimmedBase,
              model: trimmedModel,
              apiPreset: 'custom' as const,
              apiProtocol,
              access: 'https-key' as const,
            }
          : {
              label: trimmedLabel,
              apiBase: trimmedBase,
              model: trimmedModel,
              apiPreset: effectivePreset,
              apiProtocol: 'openai-compatible' as const,
              access: 'https-key' as const,
            }

    const draft: ApiDraft = trimmedKey
      ? { ...cloudBase, secret: { op: 'replace', key: trimmedKey } }
      : { ...cloudBase, secret: { op: 'keep' } }
    return { draft }
  }

  const handleTestConnection = async () => {
    if (testing) return
    const built = buildDraftPayload()
    if ('error' in built) {
      setFormError(built.error)
      return
    }
    setFormError(null)
    setTestFeedback(null)
    setTesting(true)
    try {
      const payload: ApiTest = editingEndpoint
        ? {
            draft: built.draft,
            existingEndpointId: editingEndpoint.id,
            configRev: editingEndpoint.configRev,
          }
        : {
            draft: built.draft as CreateApi,
          }
      const res = await client.endpoint.testApi(payload)
      if (!res.ok) {
        setTestFeedback({
          tone: 'error',
          text: formatApiTestError(res.error.code, model.trim()),
        })
        return
      }
      if (res.data.status === 'skipped_unsupported') {
        setTestFeedback({
          tone: 'skipped',
          text: res.data.message,
        })
        return
      }
      setTestFeedback({
        tone: 'ok',
        text: `✓ 连接成功（响应 ${res.data.latencyMs}ms），模型调用权限待确认`,
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    const built = buildDraftPayload()
    if ('error' in built) {
      setFormError(built.error)
      return
    }
    setFormError(null)
    setSaving(true)
    try {
      const mutation: ApiMutation = editingEndpoint
        ? {
            op: 'update',
            id: editingEndpoint.id,
            expectedRev: editingEndpoint.rev,
            value: built.draft,
          }
        : {
            op: 'create',
            expectedRev: 0,
            value: built.draft as CreateApi,
          }
      const res = await client.endpoint.apply(mutation)
      if (!res.ok) {
        setFormError(formatErrorCode(res.error.code, res.error.message))
        return
      }
      // Immediately clear ephemeral plaintext key from renderer memory
      setApiKeyDraft('')
      setShowKeyTemporarily(false)
      await onSaved(res.data.endpoint, res.data.op)
      if (res.data.op === 'create' && onCreateContactForEndpoint) {
        setCreatedEndpoint(res.data.endpoint)
      } else {
        onClose()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSafeClose = () => {
    setApiKeyDraft('')
    setShowKeyTemporarily(false)
    onClose()
  }

  // Post-create seamless transition to "Create AI Contact" (ui-spec §2.3)
  if (createdEndpoint) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="已添加 API 模型服务"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
        onClick={handleSafeClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="wx-popover w-[400px] max-w-full rounded-[12px] p-6 text-center"
        >
          <div className="mx-auto w-[36px] h-[36px] rounded-full bg-[#EDF9F2] text-[#07C160] flex items-center justify-center">
            <CheckIcon size={18} />
          </div>
          <h2 className="mt-3 text-[15px] font-semibold text-[#111111]">
            已添加「{createdEndpoint.label}（{createdEndpoint.model}）」
          </h2>
          <p role="status" className="mt-2 text-[12.5px] text-[#6E6E70] leading-[1.6]">
            {savedFeedback ?? '首次聊天前请测试连接。稍后也可在「服务与模型」中测试。'}
          </p>
          {onTestSaved && (
            <button
              type="button"
              disabled={testing}
              className="mt-2 text-[12px] text-[#06994C] hover:underline disabled:opacity-50"
              onClick={async () => {
                setTesting(true)
                try {
                  setSavedFeedback(await onTestSaved(createdEndpoint))
                } finally {
                  setTesting(false)
                }
              }}
            >
              {testing ? '测试中…' : savedFeedback ? '重新测试' : '测试已保存的服务'}
            </button>
          )}
          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                const target = createdEndpoint
                handleSafeClose()
                onCreateContactForEndpoint?.(target)
              }}
              className="w-full h-[36px] rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer"
            >
              立即为它创建 AI 联系人
            </button>
            <button
              type="button"
              onClick={handleSafeClose}
              className="w-full h-[34px] rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[#333333] text-[13px] cursor-pointer"
            >
              稍后再说
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? '编辑 API 模型服务' : '添加 API 模型服务'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={handleSafeClose}
    >
      <form
        onSubmit={(e) => void handleSave(e)}
        onClick={(e) => e.stopPropagation()}
        className="wx-popover max-w-full rounded-[12px] flex flex-col overflow-hidden"
        style={{ width: 'var(--wx-api-modal-width)', maxHeight: '86vh' }}
      >
        {/* Fixed header */}
        <div className="shrink-0 px-5 py-3.5 border-b border-[#EFEFEF] flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-[#111111]">
            {isEdit ? '编辑 API 模型服务' : '添加 API 模型服务'}
          </h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={handleSafeClose}
            className="p-1 rounded-[4px] text-[#888888] hover:bg-[#F2F2F3] cursor-pointer"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="wx-scroll flex-1 px-5 py-4 space-y-4">
          {/* Step A: 7 common presets + custom compatible (4x2 balanced grid) */}
          <div>
            <div className="text-[12px] text-[#6E6E70] mb-2">选择服务商</div>
            <div className="grid grid-cols-2 min-[465px]:grid-cols-4 gap-2">
              {API_PRESET_CARDS.map((card) => {
                const selected = cardId === card.id
                return (
                  <button
                    key={card.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectPresetCard(card)}
                    className="h-[50px] px-2 rounded-[8px] flex flex-col items-center justify-center text-center transition-colors cursor-pointer"
                    style={{
                      backgroundColor: selected
                        ? 'var(--wx-preset-card-active-bg)'
                        : 'var(--wx-preset-card-bg)',
                      border: selected
                        ? '1.5px solid var(--wx-preset-card-active-border)'
                        : '1px solid var(--wx-preset-card-border)',
                    }}
                  >
                    <span className="text-[12px] font-medium text-[#191919] leading-[16px] truncate max-w-full">
                      {card.title}
                    </span>
                    <span className="text-[10.5px] text-[#888888] leading-[14px] truncate max-w-full">
                      {card.subtitle}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Smart collapsed / expanded endpoint URL */}
          <div>
            {!urlExpanded && apiBase ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[6px] bg-[#F7F7F8] border border-[#EFEFEF] text-[12px]">
                <span className="text-[#6E6E70] truncate">
                  接口地址：<span className="font-mono text-[#333333]">{apiBase}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setUrlExpanded(true)}
                  className="shrink-0 text-[#888888] hover:text-[#191919] cursor-pointer"
                >
                  修改地址
                </button>
              </div>
            ) : (
              <div>
                <label htmlFor="api-base-input" className="block text-[12px] text-[#6E6E70] mb-1">
                  接口地址 *
                </label>
                <input
                  id="api-base-input"
                  type="text"
                  value={apiBase}
                  onChange={(e) => handleApiBaseChange(e.target.value)}
                  placeholder={
                    cardId === 'ollama'
                      ? 'http://127.0.0.1:11434/v1'
                      : 'https://api.example.com/v1'
                  }
                  className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white font-mono text-[12.5px] text-[#191919] focus:outline-none focus:border-[#07C160]"
                />
              </div>
            )}

            {/* Custom protocol selector ONLY when custom card is selected */}
            {cardId === 'custom' && (
              <div className="mt-2.5">
                <div className="text-[12px] text-[#6E6E70] mb-1.5">接口协议</div>
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { value: 'openai-compatible', label: 'OpenAI 兼容接口（常见）' },
                      { value: 'anthropic', label: 'Anthropic 接口' },
                      { value: 'gemini', label: 'Gemini 原生接口' },
                    ] as const
                  ).map((opt) => {
                    const active = apiProtocol === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleProtocolChange(opt.value)}
                        className="px-2.5 py-1 rounded-[6px] text-[12px] border cursor-pointer"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--wx-preset-card-active-bg)',
                                borderColor: 'var(--wx-preset-card-active-border)',
                                color: '#06994C',
                                fontWeight: 500,
                              }
                            : {
                                backgroundColor: '#FFFFFF',
                                borderColor: '#E5E5E5',
                                color: '#555555',
                              }
                        }
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Step B1: API Key (hidden for local loopback Ollama) */}
          {isLocalLoopback ? (
            <div className="rounded-[8px] px-3 py-2.5 bg-[#F5FBF7] border border-[#D4F0DF] text-[12px] text-[#2F6F4E]">
              本地 Ollama 运行在您的电脑上，无需填写 API Key。
            </div>
          ) : (
            <div>
              <label htmlFor="api-key-input" className="block text-[12px] text-[#6E6E70] mb-1">
                API Key {!canKeepExistingKey && '*'}
              </label>
              <div className="relative">
                <input
                  id="api-key-input"
                  type={showKeyTemporarily ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKeyDraft}
                  onChange={(e) => {
                    setApiKeyDraft(e.target.value)
                    setTestFeedback(null)
                    setFormError(null)
                  }}
                  placeholder={
                    canKeepExistingKey && editingEndpoint?.secretPreview
                      ? `当前已保存密钥：${editingEndpoint.secretPreview}（留空表示不修改）`
                      : '粘贴以 sk- 开头的 API Key'
                  }
                  className="w-full h-[34px] pl-2.5 pr-9 rounded-[6px] border border-[#E5E5E5] bg-white font-mono text-[12.5px] text-[#191919] placeholder:font-sans placeholder:text-[#9E9E9E] focus:outline-none focus:border-[#07C160]"
                />
                {apiKeyDraft.length > 0 && (
                  <button
                    type="button"
                    aria-label={showKeyTemporarily ? '隐藏刚输入的密钥' : '临时查看刚输入的密钥'}
                    onClick={() => setShowKeyTemporarily((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#8C8C8C] hover:text-[#333333] cursor-pointer"
                  >
                    {showKeyTemporarily ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                  </button>
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-1 text-[11.5px] text-[#8C8C8C]">
                <LockSmallIcon size={12} className="shrink-0" />
                <span>密钥由操作系统保护，加密保存在本机，不会明文存储。</span>
              </div>
            </div>
          )}

          {/* Step B2: Model Name + quick-pick pills */}
          <div>
            <label htmlFor="api-model-input" className="block text-[12px] text-[#6E6E70] mb-1">
              模型名称 *
            </label>
            <input
              id="api-model-input"
              type="text"
              value={model}
              onChange={(e) => {
                setModel(e.target.value)
                setTestFeedback(null)
                setFormError(null)
              }}
              placeholder={activeCard.modelPlaceholder}
              className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white font-mono text-[12.5px] text-[#191919] placeholder:font-sans placeholder:text-[#9E9E9E] focus:outline-none focus:border-[#07C160]"
            />
            {activeCard.quickModels.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {activeCard.quickModels.map((candidate) => {
                  const chosen = model.trim() === candidate
                  return (
                    <button
                      key={candidate}
                      type="button"
                      onClick={() => {
                        setModel(candidate)
                        setTestFeedback(null)
                        setFormError(null)
                      }}
                      className="h-[22px] px-2 rounded-full text-[11.5px] font-mono transition-colors cursor-pointer"
                      style={
                        chosen
                          ? { backgroundColor: '#EDF9F2', color: '#06994C', border: '1px solid #07C160' }
                          : { backgroundColor: '#F2F2F3', color: '#555555', border: '1px solid transparent' }
                      }
                    >
                      {candidate}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Step B3: Service Display Name */}
          <div>
            <label htmlFor="api-label-input" className="block text-[12px] text-[#6E6E70] mb-1">
              服务备注名
            </label>
            <input
              id="api-label-input"
              type="text"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value)
                setFormError(null)
              }}
              placeholder="例如：DeepSeek、公司中转"
              className="w-full h-[34px] px-2.5 rounded-[6px] border border-[#E5E5E5] bg-white text-[13px] text-[#191919] focus:outline-none focus:border-[#07C160]"
            />
          </div>

          {/* Test feedback / form validation */}
          {testFeedback && (
            <div
              role="status"
              className="rounded-[8px] px-3 py-2 text-[12px] leading-[1.5]"
              style={
                testFeedback.tone === 'ok'
                  ? { backgroundColor: '#EDF9F2', color: '#06994C' }
                  : testFeedback.tone === 'skipped'
                    ? { backgroundColor: '#F2F2F3', color: '#555555' }
                    : { backgroundColor: '#FFF1F0', color: '#D93025' }
              }
            >
              {testFeedback.text}
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="rounded-[8px] px-3 py-2 bg-[#FFF1F0] text-[#D93025] text-[12px]"
            >
              {formError}
            </div>
          )}
        </div>

        {/* Fixed footer */}
        <div className="shrink-0 px-5 py-3 border-t border-[#EFEFEF] bg-[#FAFAFB] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              disabled={testing || saving}
              title="只读取服务信息，不发送消息或调用模型"
              onClick={() => void handleTestConnection()}
              className="h-[32px] px-3 rounded-[6px] bg-white border border-[#DCDCDD] hover:bg-[#F2F2F3] text-[12.5px] text-[#333333] font-medium cursor-pointer disabled:opacity-50 shrink-0"
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            <span className="text-[11px] text-[#9E9E9E] truncate">只读检测，不扣费</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSafeClose}
              className="h-[32px] px-3.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[12.5px] text-[#333333] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || testing}
              className="h-[32px] px-4 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[12.5px] font-medium cursor-pointer disabled:opacity-50"
            >
              {saving ? '保存中…' : '保存服务'}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
