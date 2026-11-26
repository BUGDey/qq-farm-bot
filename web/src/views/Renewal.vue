<script setup lang="ts">
import type { Redemption } from '@/stores/user'
import { useStorage } from '@vueuse/core'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'
import {
  formatExpiresAt,
  formatRemaining,

  useUserStore,
} from '@/stores/user'

const userStore = useUserStore()
const accountStore = useAccountStore()
const toast = useToastStore()
const router = useRouter()

const cardCode = ref('')
const submitting = ref(false)
const redemptions = ref<Redemption[]>([])
const tokenVisible = ref(false)

// 当前登录凭证：与请求头 x-admin-token 同源，重新登录后自动更新
const tokenStorage = useStorage('admin_token', '')
const loginToken = computed(() => String(tokenStorage.value || ''))
// 默认只显示「Token」占位，点眼睛后才展开完整凭证，避免旁人一眼看到
const tokenDisplay = computed(() => {
  if (!loginToken.value)
    return '未登录'
  return tokenVisible.value ? loginToken.value : 'Token'
})

async function copyToken() {
  const token = loginToken.value
  if (!token) {
    toast.warning('当前没有登录凭证')
    return
  }
  let copied = false
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(token)
      copied = true
    }
    catch {}
  }
  // HTTP 或局域网地址下 Clipboard API 不可用，退回 execCommand
  if (!copied) {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = token
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.top = '0'
      textarea.style.left = '0'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      textarea.setSelectionRange(0, token.length)
      copied = document.execCommand('copy')
      textarea.remove()
    }
    catch {}
  }
  if (copied)
    toast.success('登录凭证已复制')
  else
    toast.error('复制失败，请手动选择复制')
}

const accounts = computed(() => accountStore.accounts)
// 账号列表对所有登录用户可见，但额度与「我的农场账号」只统计/展示本人添加的账号
const myAccounts = computed(() => {
  const username = String(userStore.username || '').trim()
  return accounts.value.filter(acc => String(acc?.owner || acc?.username || '').trim() === username)
})
const unlimited = computed(() => userStore.accountLimit < 0)
const accountUsed = computed(() => myAccounts.value.length)
const accountRemaining = computed(() => unlimited.value ? -1 : Math.max(0, userStore.accountLimit - accountUsed.value))

async function load() {
  await Promise.all([
    accountStore.fetchAccounts(),
    userStore.fetchMyRedemptions(30).then((result) => {
      redemptions.value = result.redemptions || []
    }),
  ])
}

async function renew() {
  const code = cardCode.value.trim()
  if (!code) {
    toast.warning('请输入卡密')
    return
  }
  submitting.value = true
  try {
    const result = await userStore.renew(code)
    if (!result.ok) {
      toast.error(result.error || '核销失败')
      return
    }
    toast.success(`核销成功：${result.data?.summary || '已生效'}`)
    cardCode.value = ''
    await userStore.fetchUserInfo()
    await load()
  }
  finally {
    submitting.value = false
  }
}

function goSettings() {
  router.push('/settings')
}

async function handleLogout() {
  await userStore.logout()
  toast.success('已退出登录')
  router.push('/login')
}

onMounted(load)
</script>

<template>
  <div class="space-y-4">
    <!-- 有效期概览 -->
    <div class="ui-card-elevated rounded-2xl p-5">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="text-lg text-gray-900 font-bold dark:text-gray-100">
            我的账户
          </h1>
          <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
            {{ userStore.username }} ·
            {{ userStore.isAdmin ? '超级管理员（不限额度、永久有效）' : '普通用户' }}
          </p>
        </div>
        <div class="flex items-center gap-2">
          <div
            class="flex items-center gap-2 border rounded-full px-3 py-1 text-xs"
            style="border-color: var(--surface-border); background: var(--surface-2);"
          >
            <div class="i-carbon-password text-gray-400" />
            <span class="max-w-64 truncate text-gray-600 font-mono dark:text-gray-300">
              {{ tokenDisplay }}
            </span>
            <button
              class="hover:text-primary text-gray-400 transition-colors"
              :title="tokenVisible ? '隐藏登录凭证' : '显示登录凭证'"
              @click="tokenVisible = !tokenVisible"
            >
              <div :class="tokenVisible ? 'i-carbon-view-off' : 'i-carbon-view'" />
            </button>
            <button class="text-primary hover:underline" @click="copyToken">
              复制
            </button>
          </div>
          <span
            class="rounded-full px-3 py-1 text-xs font-medium"
            :class="userStore.isExpired
              ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
              : 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300'"
          >
            {{ userStore.isExpired ? '已过期' : '有效' }}
          </span>
          <button
            class="flex items-center gap-1 border border-red-200 rounded-full px-3 py-1 text-xs text-red-600 font-medium transition-colors dark:border-red-800 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
            @click="handleLogout"
          >
            <div class="i-carbon-logout" />
            退出账号
          </button>
        </div>
      </div>

      <div class="grid mt-4 gap-3 sm:grid-cols-3">
        <div class="rounded-xl p-3" style="background: var(--surface-2);">
          <div class="text-xs text-gray-500">
            到期时间
          </div>
          <div class="mt-1 text-sm text-gray-900 font-semibold dark:text-gray-100">
            {{ formatExpiresAt(userStore.subscription) }}
          </div>
        </div>
        <div class="rounded-xl p-3" style="background: var(--surface-2);">
          <div class="text-xs text-gray-500">
            剩余时长
          </div>
          <div class="mt-1 text-sm text-gray-900 font-semibold dark:text-gray-100">
            {{ formatRemaining(userStore.subscription?.isPermanent ? null : userStore.subscription?.expiresAt ? userStore.subscription.expiresAt - Date.now() : 0) }}
          </div>
        </div>
        <div class="rounded-xl p-3" style="background: var(--surface-2);">
          <div class="text-xs text-gray-500">
            农场账号额度
          </div>
          <div class="mt-1 text-sm text-gray-900 font-semibold dark:text-gray-100">
            {{ unlimited ? `${accountUsed} / 不限` : `${accountUsed} / ${userStore.accountLimit}（剩余 ${accountRemaining}）` }}
          </div>
        </div>
      </div>
    </div>

    <!-- 续费 -->
    <div class="ui-card rounded-xl p-4">
      <h2 class="mb-3 flex items-center gap-2 text-sm text-gray-900 font-semibold dark:text-gray-100">
        <div class="i-carbon-gift" />
        卡密续费
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="cardCode"
          placeholder="输入卡密，加时卡延长有效期、额度卡提升账号配额"
          class="focus:border-primary min-w-56 flex-1 border rounded-xl px-3 py-2.5 text-sm font-mono outline-none"
          style="border-color: var(--surface-border); background: var(--input-bg); color: var(--theme-text);"
          @keyup.enter="renew"
        >
        <button
          class="bg-gradient-primary rounded-xl px-4 py-2.5 text-sm text-white font-semibold disabled:opacity-50 hover:opacity-90"
          :disabled="submitting"
          @click="renew"
        >
          {{ submitting ? '核销中…' : '立即核销' }}
        </button>
      </div>
      <p class="mt-2 text-[11px] text-gray-400">
        加时卡在未过期时会顺延有效期；已过期则从当前时间重新起算。永久卡优先级最高。
      </p>
    </div>

    <!-- 我的农场账号 -->
    <div class="ui-card rounded-xl p-4">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="flex items-center gap-2 text-sm text-gray-900 font-semibold dark:text-gray-100">
          <div class="i-carbon-user-multiple" />
          我的农场账号
        </h2>
        <button class="text-primary text-xs hover:underline" @click="goSettings">
          去配置自动化 / 掉线提醒 →
        </button>
      </div>
      <div v-if="myAccounts.length === 0" class="py-6 text-center text-sm text-gray-400">
        暂无农场账号，请在概览页或账号菜单中添加
      </div>
      <div v-else class="grid gap-2 sm:grid-cols-2">
        <div
          v-for="account in myAccounts"
          :key="account.id"
          class="flex items-center justify-between border rounded-xl px-3 py-2.5"
          style="border-color: var(--surface-border);"
        >
          <div class="min-w-0">
            <div class="truncate text-sm text-gray-900 font-medium dark:text-gray-100">
              {{ account.name || account.nick || `账号 ${account.id}` }}
            </div>
            <div class="text-[11px] text-gray-400">
              ID {{ account.id }} · {{ account.platform || '-' }}
            </div>
          </div>
          <button class="text-primary text-xs hover:underline" @click="goSettings">
            配置
          </button>
        </div>
      </div>
    </div>

    <!-- 核销记录 -->
    <div class="ui-card rounded-xl p-4">
      <h2 class="mb-3 flex items-center gap-2 text-sm text-gray-900 font-semibold dark:text-gray-100">
        <div class="i-carbon-receipt" />
        我的核销记录
      </h2>
      <div v-if="redemptions.length === 0" class="py-5 text-center text-sm text-gray-400">
        暂无记录
      </div>
      <div v-else class="space-y-2">
        <div
          v-for="item in redemptions"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-xs last:border-0"
          style="border-color: var(--surface-border);"
        >
          <span class="font-mono">{{ item.code }}</span>
          <span class="text-gray-500">
            {{ item.cardType === 'quota' ? '额度卡' : '加时卡' }} · {{ item.summary }}
          </span>
          <span class="text-gray-400">{{ new Date(item.at).toLocaleString('zh-CN', { hour12: false }) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
