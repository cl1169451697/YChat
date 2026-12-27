import { useMemo, useState } from 'react'
import type {
  CliView,
  EndpointHealth,
  EndpointViewV3,
  Onboarding,
  Platform,
} from '@shared/contracts'
import {
  getEndpointHealthPresentation,
  getProviderDisplayName,
  getProviderLoginApp,
  isCliEndpoint,
  isEndpointReady,
} from '@renderer/lib/format'
import { YChatAppIcon } from './Icons'

type OnboardingViewProps = {
  platform: Platform
  onboarding: Onboarding
  endpoints: readonly EndpointViewV3[]
  health: readonly EndpointHealth[]
  detecting: boolean
  completing: boolean
  errorMessage: string | null
  onCheck?: (endpoint: CliView) => Promise<void>
  onDetectCli: () => Promise<void>
  onComplete: (mode: 'enter' | 'enter_with_samples' | 'skip') => Promise<void>
  onOpenAddApi: () => void
}

const CLI_ORDER: readonly CliView['provider'][] = ['codex', 'antigravity', 'claude-code']

export function OnboardingView({
  platform,
  onboarding,
  endpoints,
  health,
  detecting,
  completing,
  errorMessage,
  onCheck,
  onDetectCli,
  onComplete,
  onOpenAddApi,
}: OnboardingViewProps) {
  const [createSamples, setCreateSamples] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const cliEndpoints = useMemo(() => {
    const list = endpoints.filter(isCliEndpoint)
    return [...list].sort(
      (a, b) => CLI_ORDER.indexOf(a.provider) - CLI_ORDER.indexOf(b.provider),
    )
  }, [endpoints])

  const healthById = useMemo(() => {
    const map = new Map<string, EndpointHealth>()
    for (const h of health) map.set(h.endpointId, h)
    for (const h of onboarding.scan.items) map.set(h.endpointId, h)
    return map
  }, [health, onboarding.scan.items])

  const readyCliCount = useMemo(
    () => cliEndpoints.filter((ep) => isEndpointReady(healthById.get(ep.id))).length,
    [cliEndpoints, healthById],
  )

  const isScanning = detecting || onboarding.scan.status === 'running'
  const hasReadyEngine = platform !== 'win32' && readyCliCount > 0

  return (
    <div
      aria-label="首次启动引导"
      className="relative flex flex-col h-screen w-screen overflow-hidden select-none"
      style={{ backgroundColor: 'var(--wx-onboarding-bg)' }}
    >
      {/* Top 44px window drag safe strip (accommodates macOS traffic lights or Win32 top-right controls) */}
      <div
        className="window-drag shrink-0 w-full"
        style={{
          height: 44,
          paddingRight: platform === 'win32' ? 120 : 0,
        }}
      />

      {/* Centered scrollable area holding the single WeChat white card */}
      <div className="wx-scroll flex-1 flex items-center justify-center px-6 py-5">
        <div
          className="w-full rounded-[12px] border"
          style={{
            maxWidth: 'var(--wx-onboarding-card-width)',
            backgroundColor: 'var(--wx-onboarding-card-bg)',
            borderColor: 'var(--wx-onboarding-card-border)',
            boxShadow: 'var(--wx-onboarding-card-shadow)',
            padding: '28px 36px 30px',
          }}
        >
          {/* App Identity */}
          <div className="flex flex-col items-center text-center">
            <YChatAppIcon size={48} />
            <h1 className="mt-3 text-[18px] font-semibold leading-[24px] text-[#111111]">
              欢迎使用 Y信
            </h1>
            <p className="mt-1 text-[13px] leading-[20px] text-[#6E6E70]">
              把 AI 当微信好友，建个群就能一起干活
            </p>
          </div>

          {platform === 'win32' ? (
            <p className="mt-5 text-center text-[12.5px] text-[#6E6E70]">
              Windows 支持 API 服务和本地 Ollama。本机命令行工具暂仅支持 macOS。
            </p>
          ) : <div className="mt-6">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[12.5px] font-medium text-[#444444]">本机 AI 工具检测</span>
              <button
                type="button"
                disabled={isScanning}
                onClick={() => void onDetectCli()}
                className="text-[12px] font-medium text-[#07C160] hover:text-[#06AD56] disabled:text-[#A5A4A8] cursor-pointer disabled:cursor-default"
              >
                {isScanning ? '检测中…' : '重新检测'}
              </button>
            </div>

            <div className="rounded-[8px] border border-[#EFEFEF] bg-[#FAFAFB] divide-y divide-[#EFEFEF] overflow-hidden">
              {cliEndpoints.map((ep) => {
                const h = healthById.get(ep.id)
                const pres = getEndpointHealthPresentation(ep, h)
                const isExpanded = expandedId === ep.id
                const loginApp = getProviderLoginApp(ep.provider)
                const name = getProviderDisplayName(ep.provider)

                let badgeLabel = pres.badge
                let dotColor = '#A5A4A8'
                let badgeBg = '#F2F2F3'
                let badgeText = '#7A7A7D'
                let helpLine: string | null = null

                if (isScanning) {
                  badgeLabel = '检测中…'
                } else if (pres.ready) {
                  badgeLabel = '已就绪'
                  dotColor = '#07C160'
                  badgeBg = '#EDF9F2'
                  badgeText = '#06994C'
                } else if (pres.badge === '需登录') {
                  badgeLabel = '需先登录'
                  dotColor = '#E69B00'
                  badgeBg = '#FFF7E6'
                  badgeText = '#B26A00'
                  helpLine = `请在本机打开 ${loginApp} 完成登录后，点击上方「重新检测」。`
                } else if (pres.notInstalled) {
                  badgeLabel = '未安装'
                  dotColor = '#A5A4A8'
                  badgeBg = '#F2F2F3'
                  badgeText = '#7A7A7D'
                  helpLine = `本机尚未安装 ${name}，按官方指引安装登录即可，也可直接改用 API Key。`
                } else if (pres.badge === '检测超时') {
                  dotColor = '#E69B00'
                  badgeBg = '#FFF7E6'
                  badgeText = '#B26A00'
                  helpLine = pres.description
                } else if (pres.badge === '需更新') {
                  dotColor = '#FA5151'
                  badgeBg = '#FFF1F0'
                  badgeText = '#D93025'
                  helpLine = pres.description
                } else {
                  helpLine = pres.description
                }

                const clickable = Boolean(helpLine) && !pres.ready && !isScanning

                return (
                  <div key={ep.id}>
                    <button
                      type="button"
                      disabled={!clickable}
                      aria-expanded={clickable ? isExpanded : undefined}
                      onClick={() => {
                        if (clickable) setExpandedId(isExpanded ? null : ep.id)
                      }}
                      className={`w-full min-h-[44px] px-[14px] flex items-center justify-between gap-2 text-left ${
                        clickable ? 'hover:bg-[#F2F2F3] cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <span className="text-[13px] font-medium text-[#191919]">{name}</span>
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium"
                        style={{ backgroundColor: badgeBg, color: badgeText }}
                      >
                        <span
                          className={`w-[6px] h-[6px] rounded-full ${isScanning ? 'wx-dot-1' : ''}`}
                          style={{ backgroundColor: dotColor }}
                        />
                        {badgeLabel}
                      </span>
                    </button>
                    {clickable && isExpanded && helpLine && (
                      <div className="px-[14px] pb-2.5 text-[12px] text-[#6E6E70] leading-[1.5]">
                        {helpLine}
                        {h?.cli === 'present' && onCheck && (
                          <button type="button" className="ml-2 text-[#06994C]" onClick={() => void onCheck(ep)}>
                            验证登录与协议
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <p className="mt-2 text-[11.5px] text-[#8C8C8C] leading-[1.5]">
              检测仅检查本机安装与登录状态，不会发送聊天消息，也不会保存您的账号密码。
            </p>
          </div>}

          {/* Optional default sample contacts checkbox (shown only when >= 1 CLI engine is ready) */}
          {hasReadyEngine && (
            <label className="mt-4 flex items-center gap-2 text-[12.5px] text-[#333333] cursor-pointer">
              <input
                type="checkbox"
                checked={createSamples}
                onChange={(e) => setCreateSamples(e.target.checked)}
                className="w-[15px] h-[15px] accent-[#07C160] cursor-pointer"
              />
              <span>自动创建两位示例好友（开发、审查），马上体验群聊</span>
            </label>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mt-3 rounded-[8px] px-3 py-2 bg-[#FFF1F0] border border-[#FFCCC7] text-[12px] text-[#D93025]"
            >
              {errorMessage}
            </div>
          )}

          {/* Stacked zero-friction primary & secondary actions */}
          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              disabled={completing}
              onClick={() =>
                void onComplete(hasReadyEngine && createSamples ? 'enter_with_samples' : 'enter')
              }
              className="w-full h-[38px] rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13.5px] font-medium transition-colors cursor-pointer disabled:opacity-55"
            >
              {completing ? '正在进入…' : hasReadyEngine ? '开始使用' : '先进入主界面'}
            </button>

            <button
              type="button"
              disabled={completing}
              onClick={onOpenAddApi}
              className="w-full h-[38px] rounded-[6px] bg-[#F2F2F3] hover:bg-[#E7E7E9] text-[#191919] text-[13.5px] font-medium transition-colors cursor-pointer disabled:opacity-55"
            >
              {platform === 'win32' ? '添加 API 或本地模型好友' : '用 API Key 添加模型好友'}
            </button>
          </div>

          <div className="mt-3 text-center">
            <button
              type="button"
              disabled={completing}
              onClick={() => void onComplete('skip')}
              className="text-[12px] text-[#8C8C8C] hover:text-[#444444] cursor-pointer"
            >
              暂不配置，直接跳过
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
