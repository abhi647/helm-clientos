'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { IconArrowRight as ArrowRight, IconChartBar as ChartBar, IconPlugConnected as PlugConnected, IconReceipt as Receipt, IconShieldCheck as ShieldCheck, IconSparkles as Sparkles } from '@tabler/icons-react'
import { BrandMark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

// bump with each release that has something to tell; everyone sees it once per release
const RELEASE = '2026-12-billing-mcp'
const KEY = `helm_whats_new_${RELEASE}`

type Item = { icon: React.ReactNode; title: string; body: string; href?: string; cta?: string }

const TEAM: Item[] = [
  { icon: <ChartBar />, title: 'Billing, from delivery to collection', href: '/finance', cta: 'Open Finance',
    body: 'See delivered, customer-approved, invoiced, collected and outstanding value together. Filter the ledger by customer, status and date.' },
  { icon: <Receipt />, title: 'Every customer has a billing view', body: 'Open a customer workspace to see its statements, invoices and balances alongside the work being delivered.' },
  { icon: <PlugConnected />, title: 'Connect Helm to your AI', href: '/admin', cta: 'See MCP setup',
    body: 'Use Helm from Claude, ChatGPT or Grok through MCP. Create projects and tasks, set pricing and prepare billing without leaving the conversation.' },
  { icon: <ShieldCheck />, title: 'Powerful, with guardrails', body: 'The assistant acts with your Helm role. Financial submissions need confirmation, and billed work cannot be deleted.' },
]

const CUSTOMER: Item[] = [
  { icon: <Receipt />, title: 'A clearer billing trail', body: 'If you manage billing, follow each delivery statement through review and approval, with the supporting work and period kept together.' },
  { icon: <ShieldCheck />, title: 'Your approvals stay yours', body: 'AI tools can help the Seven Billion team prepare work and billing, but only your authorised people can approve customer-facing pricing and statements.' },
]

/** Once per release, a short note on what changed. Remembered in this browser; nothing is stored about the person. */
export function WhatsNew({ audience }: { audience: 'team' | 'customer' }) {
  // seen before in this browser (or switched off for tests and demos); on the server, assume seen
  const seen = useSyncExternalStore(() => () => {}, () => {
    try { return !!localStorage.getItem(KEY) || !!localStorage.getItem('helm_whats_new_off') } catch { return true }
  }, () => true)
  const [dismissed, setDismissed] = useState(false)
  const open = !seen && !dismissed
  const close = () => {
    setDismissed(true)
    try { localStorage.setItem(KEY, new Date().toISOString()) } catch { /* nothing to remember */ }
  }
  const items = audience === 'team' ? TEAM : CUSTOMER
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90dvh] gap-0 overflow-hidden p-0 sm:max-w-[540px] [&_[data-slot=dialog-close]]:text-primary-foreground [&_[data-slot=dialog-close]]:hover:bg-white/10">
        <div className="relative overflow-hidden bg-primary px-6 pt-6 pb-5 text-primary-foreground">
          <div aria-hidden className="absolute -top-20 -right-14 size-48 rounded-full border border-white/15 bg-white/5" />
          <div aria-hidden className="absolute -right-6 -bottom-20 size-36 rounded-full border border-white/10" />
          <DialogHeader className="relative text-left">
            <p className="m-0 flex items-center gap-2 text-xs font-semibold tracking-wide text-primary-foreground/80 uppercase"><BrandMark size={20} title="" />Helm · What&apos;s new</p>
            <DialogTitle className="mt-3 text-xl text-primary-foreground">{audience === 'team' ? 'A clearer way to run billing' : 'Billing is clearer in Helm'}</DialogTitle>
            <DialogDescription className="text-primary-foreground/75">{audience === 'team' ? 'See the whole money journey—and work with Helm from your AI assistant.' : 'See what was delivered, review it and keep approvals in one place.'}</DialogDescription>
          </DialogHeader>
        </div>
        <div className="max-h-[58dvh] overflow-y-auto px-6 py-5">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {items.map((it) => (
              <li key={it.title} className="flex gap-3">
                <span aria-hidden className="grid size-8 flex-none place-items-center rounded-lg bg-primary/10 text-primary [&>svg]:size-4">{it.icon}</span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold">{it.title}</span>
                  <span className="block text-[13px] leading-relaxed text-muted-foreground">{it.body}</span>
                  {it.href ? <Link href={it.href} onClick={close} className="mt-1 inline-flex items-center gap-1 text-[13px] font-medium">{it.cta}<ArrowRight className="size-3.5" /></Link> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
        <DialogFooter className="border-t border-border bg-muted/30 px-6 py-4">
          <span className="mr-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex"><Sparkles className="size-3.5 text-primary" />New in December 2026</span>
          <Button onClick={close}>Explore Helm</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
