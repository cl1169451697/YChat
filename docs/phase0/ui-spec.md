# YChat 桌面界面

## 1. 浅色主题

下面的基础色板与 [样式变量](../../src/renderer/src/styles/tokens.css) 一起接受契约测试。

```css
:root {
  /* === 左一：极窄图标导航栏 === */
  --wx-rail-bg: #E7E6E4;
  --wx-rail-border: #E0DFDD;
  --wx-rail-icon: #666664;
  --wx-rail-icon-hover-bg: rgba(0, 0, 0, 0.05);
  --wx-rail-icon-active: #07C160;

  /* === 左二：会话 / 通讯录列表栏 === */
  --wx-list-bg: #F2F2F3;
  --wx-list-border: #E7E7E7;
  --wx-search-bg: #FBFBFB;
  --wx-search-border: #EAEAEA;
  --wx-search-placeholder: #9E9E9E;
  --wx-list-hover: #EAEAEB;
  --wx-list-selected: #06B783;
  --wx-list-selected-text: #FFFFFF;
  --wx-list-selected-sub: rgba(255, 255, 255, 0.85);
  --wx-list-selected-meta: rgba(255, 255, 255, 0.76);
  --wx-text-primary: #191919;
  --wx-text-secondary: #888888;
  --wx-text-muted: #A5A4A8;
  --wx-icon-muted: #B8B8BC;
  --wx-badge-red: #FA5151;
  --wx-badge-text: #FFFFFF;

  /* === 右侧：主聊天与名片区 === */
  --wx-chat-bg: #FBFBFB;
  --wx-header-bg: #FDFDFD;
  --wx-header-title: #111111;
  --wx-divider: #EFEFEF;
  --wx-banner-text: #6E6E70;
  --wx-timeline-time: #9B9B9D;

  /* === 聊天气泡 === */
  --wx-bubble-peer-bg: #F2F2F4;
  --wx-bubble-peer-text: #191919;
  --wx-bubble-self-bg: #95EC69;
  --wx-bubble-self-hover: #8CE360;
  --wx-bubble-self-text: #111111;
  --wx-bubble-quote-bg: #EFEFEF;
  --wx-bubble-quote-text: #6E6E70;
  --wx-mention-self-ink: #0B5D2A;
  --wx-mention-peer-ink: #2B6CB0;

  /* === 底部输入卡片与按钮 === */
  --wx-composer-bg: #FBFBFB;
  --wx-composer-border: #E5E5E5;
  --wx-composer-border-focus: #D0D0D2;
  --wx-send-disabled-bg: #ECECEC;
  --wx-send-disabled-text: #B5B5B5;
  --wx-send-active-bg: #07C160;
  --wx-send-active-hover: #06AD56;
  --wx-send-active-text: #FFFFFF;

  /* === 状态语义色（克制用于锁态、健康点与停止待核实卡片） === */
  --wx-status-ok: #07C160;
  --wx-status-warn-bg: #FFF7E6;
  --wx-status-warn-border: #FFD591;
  --wx-status-warn-text: #B26A00;
  --wx-status-err-bg: #FFF1F0;
  --wx-status-err-border: #FFCCC7;
  --wx-status-err-text: #D93025;

  /* === 滚动条与浮层 === */
  --wx-scrollbar-thumb: rgba(0, 0, 0, 0.22);
  --wx-scrollbar-thumb-hover: rgba(0, 0, 0, 0.36);
  --wx-popover-bg: #FFFFFF;
  --wx-popover-shadow: 0 6px 20px rgba(0, 0, 0, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.05);
}
```

## 2. 三栏布局

### 2.1 导航栏

左侧导航宽 64 px，顶部为 macOS 窗口控件预留空间。聊天和通讯录共用一个窗口。

### 2.2 列表

列表宽 240 px，顶部栏高 52 px。选择会话后，右侧显示消息时间线和输入区。选择联系人后，右侧显示名片和记忆入口。

#### 2.2.1 会话摘要

会话行显示头像、标题、最近消息摘要和未读状态。联系人私有记忆不进入列表。

#### 2.2.2 群头像

[拼合算法](../../src/renderer/src/lib/mosaic.ts) 按成员顺序取前九个头像。外框宽高各 36 px，内边距 2 px，格间距 1.5 px。人数不足一整排时，首排居中。

| 人数 | 各排头像数 |
| --- | --- |
| 1、2 | 1 或 2 |
| 3、4 | 1 + 2 或 2 + 2 |
| 5、6 | 2 + 3 或 3 + 3 |
| 7、8、9 | 1、2 或 3 个在首排，后两排各 3 个 |

### 2.3 对话区

群聊输入框支持从候选列表选择成员。引用保留发送时的片段。执行步骤默认折叠成一行，展开后可逐文件查看只读 Diff。授权和撤回在单独的确认流程中完成。
