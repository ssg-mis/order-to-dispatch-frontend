"use client"

import { useEffect, useState } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Eye, FileDown, FileSpreadsheet, FileText, Loader2 } from "lucide-react"
import { depotApi, reportsApi } from "@/lib/api-service"
import { generatePendingSaudaPdf, type PendingSaudaReport } from "@/lib/pending-sauda-pdf"
import { generatePendingSaudaExcel } from "@/lib/pending-sauda-excel"
import { useToast } from "@/hooks/use-toast"

const ALL = "__all__"

// Local date as YYYY-MM-DD (offset in days from today)
const isoDay = (offsetDays = 0) => {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

type ExportKind = "preview" | "pdf" | "excel"

export function PendingSaudaModal({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { toast } = useToast()
  const [depots, setDepots] = useState<string[]>([])
  const [depot, setDepot] = useState(ALL)
  // Report "upto" date — defaults to yesterday, same as before
  const [uptoDate, setUptoDate] = useState(isoDay(-1))
  // Optional "from" DO date — blank means from the beginning (same as before)
  const [fromDate, setFromDate] = useState("")
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [loading, setLoading] = useState<ExportKind | null>(null)

  // Each time the dialog opens, list the Active Depot Master depots plus any depot that
  // has pending DOs but is missing from the master. Inactive depots are never listed.
  useEffect(() => {
    if (!open) return
    setDepot(ALL)
    setUptoDate(isoDay(-1))
    setFromDate("")
    setOptionsLoading(true)
    Promise.allSettled([depotApi.getAll({ all: "true" }), reportsApi.getPendingSauda()])
      .then(([masterRes, pendingRes]) => {
        const names: string[] = []
        const inMaster = new Set<string>()
        if (masterRes.status === "fulfilled") {
          const items = masterRes.value?.data?.depots || (Array.isArray(masterRes.value?.data) ? masterRes.value.data : [])
          items.forEach((d: any) => {
            if (!d?.depot_name) return
            const name = String(d.depot_name).trim()
            inMaster.add(name.toUpperCase())
            if (String(d.status || "").toLowerCase() === "active") names.push(name)
          })
        }
        if (pendingRes.status === "fulfilled") {
          ((pendingRes.value?.data as PendingSaudaReport)?.depotOptions || [])
            .forEach((n) => n && !inMaster.has(n.trim().toUpperCase()) && names.push(n.trim()))
        }
        const seen = new Set<string>()
        const unique = names.filter((n) => {
          const k = n.toUpperCase()
          if (!n || seen.has(k)) return false
          seen.add(k)
          return true
        })
        setDepots(unique.sort((a, b) => a.localeCompare(b)))
      })
      .finally(() => setOptionsLoading(false))
  }, [open])

  const toValid = /^\d{4}-\d{2}-\d{2}$/.test(uptoDate) && uptoDate <= isoDay(0)
  const fromValid = !fromDate || (/^\d{4}-\d{2}-\d{2}$/.test(fromDate) && fromDate <= uptoDate)
  const dateValid = toValid && fromValid
  const dateError = !toValid
    ? "To Date cannot be empty or after today."
    : !fromValid ? "From Date cannot be after To Date." : ""

  const generate = async (kind: ExportKind) => {
    if (!dateValid) {
      toast({ title: "Select valid dates", description: dateError, variant: "destructive" })
      return
    }
    setLoading(kind)
    try {
      const depoName = depot === ALL ? "" : depot
      const params: Record<string, string> = { upto_date: uptoDate }
      if (fromDate) params.from_date = fromDate
      if (depoName) params.depo_name = depoName
      const res = await reportsApi.getPendingSauda(params)
      if (!res.success || !res.data) throw new Error(res.message || "Failed to fetch report")
      const report = res.data as PendingSaudaReport
      // All Depots: list every Active depot that has no pending sauda, so it shows "NO PENDING SAUDA"
      let emptyDepots: string[] = []
      if (!depoName) {
        const present = new Set<string>()
        report.months.forEach((m) => {
          (m.depots || []).forEach((d) => present.add(String(d.name || "").trim().toUpperCase()))
          m.rows.forEach((r) => r.depo_name && present.add(String(r.depo_name).trim().toUpperCase()))
        })
        emptyDepots = depots.filter((d) => !present.has(d.trim().toUpperCase()))
      }
      // An empty report still produces a file, marked "NO PENDING SAUDA"
      if (kind === "excel") {
        generatePendingSaudaExcel(report, depoName || undefined, emptyDepots, { uptoDate, fromDate })
      } else {
        generatePendingSaudaPdf(report, depoName || undefined, emptyDepots, { uptoDate, fromDate, mode: kind === "pdf" ? "download" : "preview" })
      }
      onOpenChange(false)
    } catch (e: any) {
      toast({ title: "Could not generate report", description: e?.message || "An error occurred.", variant: "destructive" })
    } finally {
      setLoading(null)
    }
  }

  const busy = loading !== null || optionsLoading

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[92vw] max-w-md p-0 gap-0 flex flex-col overflow-hidden">
        <DialogHeader className="px-6 py-4 border-b shrink-0" style={{ background: "oklch(0.97 0.012 245)" }}>
          <DialogTitle className="flex items-center gap-2 text-base font-black text-slate-900">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl" style={{ background: "oklch(0.42 0.18 265 / 0.12)" }}>
              <FileText className="h-4 w-4" style={{ color: "oklch(0.42 0.18 265)" }} />
            </div>
            CP Pending Sauda Report
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 py-5 space-y-3">
          <p className="text-xs text-slate-500">
            Choose the date and depot to export. "All Depots" lists every depot, split depot-wise under each month.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] font-bold uppercase tracking-widest text-slate-400 block mb-1">From Date</label>
              <Input
                type="date"
                value={fromDate}
                max={uptoDate || isoDay(0)}
                onChange={(e) => setFromDate(e.target.value)}
                className="h-10 text-sm rounded-xl border-slate-200 bg-slate-50"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase tracking-widest text-slate-400 block mb-1">To Date</label>
              <Input
                type="date"
                value={uptoDate}
                min={fromDate || undefined}
                max={isoDay(0)}
                onChange={(e) => setUptoDate(e.target.value)}
                className="h-10 text-sm rounded-xl border-slate-200 bg-slate-50"
              />
            </div>
          </div>
          <p className={`-mt-1 text-[11px] ${dateError ? "text-red-500" : "text-slate-400"}`}>
            {dateError || "DO Date between From and To, still pending at the end of To Date. Leave From blank for all older sauda."}
          </p>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-widest text-slate-400 block mb-1">Depo Name</label>
            <Select value={depot} onValueChange={setDepot} disabled={optionsLoading}>
              <SelectTrigger className="h-10 text-sm rounded-xl border-slate-200 bg-slate-50">
                <SelectValue placeholder={optionsLoading ? "Loading…" : "Select depot"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All Depots</SelectItem>
                {depots.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="px-6 py-4 border-t shrink-0 flex flex-wrap items-center justify-end gap-2 bg-white" style={{ borderColor: "oklch(0.90 0.025 245)" }}>
          <Button variant="outline" size="sm" className="rounded-xl" onClick={() => onOpenChange(false)} disabled={loading !== null}>Cancel</Button>
          <Button variant="outline" size="sm" className="rounded-xl gap-1.5 font-bold" onClick={() => generate("preview")} disabled={busy || !dateValid}>
            {loading === "preview" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />} Preview
          </Button>
          <Button size="sm" className="rounded-xl gap-1.5 font-bold bg-emerald-600 hover:bg-emerald-700" onClick={() => generate("excel")} disabled={busy || !dateValid}>
            {loading === "excel" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5" />} Excel
          </Button>
          <Button size="sm" className="rounded-xl gap-1.5 font-bold" style={{ background: "oklch(0.42 0.18 265)" }} onClick={() => generate("pdf")} disabled={busy || !dateValid}>
            {loading === "pdf" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5" />} PDF
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
