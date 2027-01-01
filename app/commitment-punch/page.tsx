"use client"

import { useState, useCallback, useEffect, useMemo } from "react"
import type React from "react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { FileUploadField } from "@/components/file-upload-field"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Save, Plus, Trash2, CheckCircle2, RefreshCw, ChevronRight, CalendarIcon, ArrowUpDown, ArrowUp, ArrowDown, XCircle } from "lucide-react"
import { Textarea } from "@/components/ui/textarea"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/hooks/use-auth"
import { customerApi, commitmentPunchApi, brokerApi, salespersonApi, skuDetailsApi, depotApi } from "@/lib/api-service"
import { usePersistedColumns } from "@/hooks/use-persisted-columns"
import { useColumnOrder } from "@/hooks/use-column-order"
import { SortableTableHead } from "@/components/ui/sortable-table-head"
import { ColumnDragProvider } from "@/components/ui/column-drag-provider"
import { AsyncCombobox } from "@/components/ui/async-combobox"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { format } from "date-fns"
import { cn } from "@/lib/utils"

// ─── Types ────────────────────────────────────────────────────

type ProductRow = {
  id: string
  oil_type: string
  quantity: string
  unit: string
  rate: string
}

type PendingCommitment = {
  id: number
  commitment_no: string
  commitment_date: string
  party_name: string
  oil_type: string
  quantity: number
  unit: string
  rate: number
  order_type: string
  transport_type: string
  planned1: string
  processed_qty: number
  remaining_qty: number
  delivery_qty?: number
  po_pending_qty?: number
  po_preclose_qty?: number
  status?: "Pending" | "Completed" | "Preclosed" | "Approval Pending"
  preclose_qty?: number
  pending_excess_request_id?: number | null
  pending_excess_mt?: number | null
  preclose_remarks?: string | null
  preclosed_at?: string | null
}

// Only open commitments can be processed / preclosed
const isSelectable = (row: PendingCommitment) => !row.status || row.status === "Pending"

const StatusBadge = ({ status }: { status?: string }) => {
  const s = status || "Pending"
  const cls = s === "Preclosed" || s === "Rejected"
    ? "border-red-200 bg-red-50 text-red-700"
    : s === "Completed" || s === "Approved"
      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
      : s === "Approval Pending"
        ? "border-amber-200 bg-amber-50 text-amber-700"
        : "border-blue-200 bg-blue-50 text-blue-700"
  return <Badge variant="outline" className={`text-xs ${cls}`}>{s}</Badge>
}

// Request to process more than the commitment pending (reviewed by an approver)
type ExcessRequest = {
  id: number
  commitment_id: number
  commitment_no: string
  party_name: string
  oil_type: string
  status: "Pending" | "Approved" | "Rejected"
  rows: { sku: string; sku_quantity: number; sku_rate?: number; _mt?: number }[]
  commitment_qty: number
  processed_mt_at_request: number
  preclose_mt_at_request: number
  pending_mt_at_request: number
  requested_mt: number
  excess_mt: number
  reason: string
  requested_by: string | null
  requested_at: string
  reviewed_by: string | null
  reviewed_at: string | null
  review_remarks: string | null
  pending_mt_at_review: number | null
  order_nos: string[] | null
}

const fmtMt = (v: any) => (v === null || v === undefined || v === "" ? "—" : Number(v).toFixed(4))
const fmtDateTime = (v?: string | null) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—")

// Shown on a commitment whose excess-quantity request is waiting for approval
const ApprovalPendingTag = ({ mt }: { mt?: number | null }) => (
  <Badge variant="outline" className="ml-2 border-amber-200 bg-amber-50 font-sans text-[10px] text-amber-700" title={mt != null ? `Excess request of ${Number(mt).toFixed(4)} MT waiting for approval` : undefined}>
    Approval Pending
  </Badge>
)

type SkuRow = {
  id: string
  sku: string
  qty: string
  rate: string
  mt?: number
}

// ─── Constants ────────────────────────────────────────────────

const OIL_TYPES = ["Palm Oil", "Soya Oil", "Rice Oil"]
const TRANSPORT_TYPES = ["Self", "Party", "Company", "Ex-Depot"]

const PAGE_COLUMNS = [
  { id: "commitment_no",  label: "Commitment No." },
  { id: "commitment_date", label: "Date" },
  { id: "party_name",    label: "Customer Name" },
  { id: "oil_type",      label: "Oil Type" },
  { id: "rate",          label: "Rate" },
  { id: "quantity",      label: "Qty (MT)" },
  { id: "processed_qty", label: "PO Raised (MT)" },
  { id: "delivery_qty",  label: "Delivery Qty (MT)" },
  { id: "po_pending_qty", label: "PO Pending Qty (MT)" },
  { id: "po_preclose_qty", label: "Pre-close PO Qty (MT)" },
  { id: "remaining_qty", label: "Commitment Pending (MT)" },
  { id: "preclose_qty", label: "Pre-close Commitment Qty (MT)" },
] as const
type ColId = typeof PAGE_COLUMNS[number]["id"]
// New columns are shown even for users whose saved column preferences predate them
const ALWAYS_SHOWN_COLS: ColId[] = ["po_preclose_qty", "preclose_qty"]
// History tab: the pending columns are replaced by the pre-close columns
const HISTORY_HIDDEN_COLS: ColId[] = ["po_pending_qty", "remaining_qty"]
// Excess over the commitment pending allowed (with approval), as % of the commitment qty
const MAX_EXCESS_PCT = 5

// ═══════════════════════════════════════════════════════════════
// MAIN PAGE
// ═══════════════════════════════════════════════════════════════

export default function CommitmentPunchPage() {
  const { toast } = useToast()
  const { user, isAdmin, isFeatureEnabled } = useAuth()

  // ── Pending table state ─────────────────────────────────────
  const [pendingList, setPendingList] = useState<PendingCommitment[]>([])
  const [isLoadingPending, setIsLoadingPending] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [activeTab, setActiveTab] = useState<"pending" | "history" | "approvals">("pending")

  // ── Excess-quantity approvals ───────────────────────────────
  const [excessRequests, setExcessRequests] = useState<ExcessRequest[]>([])
  const [isLoadingExcess, setIsLoadingExcess] = useState(false)
  const [canApproveExcess, setCanApproveExcess] = useState(false)
  const [excessStatusFilter, setExcessStatusFilter] = useState<"all" | "Pending" | "Approved" | "Rejected">("Pending")
  const [excessReason, setExcessReason] = useState("")
  const [reviewTarget, setReviewTarget] = useState<{ req: ExcessRequest; action: "approve" | "reject" } | null>(null)
  const [reviewRemarks, setReviewRemarks] = useState("")
  const [isReviewing, setIsReviewing] = useState(false)
  const [historyList, setHistoryList] = useState<PendingCommitment[]>([])
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)

  // ── Preclose dialog ─────────────────────────────────────────
  const [isPrecloseOpen, setIsPrecloseOpen] = useState(false)
  const [precloseRemarks, setPrecloseRemarks] = useState("")
  const [isPreclosing, setIsPreclosing] = useState(false)

  // ── Add Commitment dialog ───────────────────────────────────
  const [isAddOpen, setIsAddOpen] = useState(false)

  // ── Process dialog ──────────────────────────────────────────
  const [isProcessOpen, setIsProcessOpen] = useState(false)
  const [processPoNo, setProcessPoNo] = useState("")
  const [processPoDate, setProcessPoDate] = useState("")
  const [processDeliveryPurpose, setProcessDeliveryPurpose] = useState("week-on-week")
  const [processDepoName, setProcessDepoName] = useState("Banari")
  const [processAdvancePaymentTaken, setProcessAdvancePaymentTaken] = useState("NO")
  const [processAdvancePayment, setProcessAdvancePayment] = useState("")
  const [processPaymentTerms, setProcessPaymentTerms] = useState("7days")
  const [processOrderTypeThrough, setProcessOrderTypeThrough] = useState("")
  const [processOrderType, setProcessOrderType] = useState("regular")
  const [processStartDate, setProcessStartDate] = useState("")
  const [processEndDate, setProcessEndDate] = useState("")
  const [processActualDeliveryDate, setProcessActualDeliveryDate] = useState("")
  const [processUploadCopy, setProcessUploadCopy] = useState<File | null>(null)
  const [processRemarks, setProcessRemarks] = useState("")
  const [processDeliveryDateError, setProcessDeliveryDateError] = useState("")
  const [processFuturePeriodDate, setProcessFuturePeriodDate] = useState("")
  const [processOrderCategory, setProcessOrderCategory] = useState("Sales")
  const [isFuturePeriodDatePickerOpen, setIsFuturePeriodDatePickerOpen] = useState(false)
  const [isActualDeliveryPickerOpen, setIsActualDeliveryPickerOpen] = useState(false)
  const [skuRows, setSkuRows] = useState<SkuRow[]>([
    { id: "1", sku: "", qty: "", rate: "" },
  ])
  const [isProcessing, setIsProcessing] = useState(false)
  const [skuRegistry, setSkuRegistry] = useState<Record<string, any>>({})

  // ── PO Raised Details popup ────────────────────────────────────────
  const [isDetailsOpen, setIsDetailsOpen] = useState(false)
  const [detailsRow, setDetailsRow] = useState<PendingCommitment | null>(null)
  const [detailsData, setDetailsData] = useState<any>(null)
  const [isLoadingDetails, setIsLoadingDetails] = useState(false)

  // ── Add Commitment form state ───────────────────────────────
  const [commitmentDate, setCommitmentDate] = useState(new Date().toISOString().split("T")[0])
  const [partyName, setPartyName] = useState("")
  const [contactPerson, setContactPerson] = useState("")
  const [whatsappNo, setWhatsappNo] = useState("")
  const [customerAddress, setCustomerAddress] = useState("")
  const [customerList, setCustomerList] = useState<any[]>([])
  const [orderType, setOrderType] = useState("")
  const [transportType, setTransportType] = useState("")
  const [brokerName, setBrokerName] = useState("")
  const [salespersonName, setSalespersonName] = useState("")
  const [rows, setRows] = useState<ProductRow[]>([
    { id: "1", oil_type: "Rice Oil", quantity: "", unit: "Metric Ton", rate: "" },
  ])
  const [isSubmitting, setIsSubmitting] = useState(false)

  // ── Load pending commitments ────────────────────────────────
  const loadPending = useCallback(async () => {
    setIsLoadingPending(true)
    try {
      const res = await commitmentPunchApi.getPending({ tab: "pending", limit: 500 })
      if (res.success) {
        const list: PendingCommitment[] = res.data?.commitments || []
        setPendingList(list)
        // Drop any selection that is no longer open (e.g. just preclosed)
        setSelectedIds(prev => new Set([...prev].filter(id => list.some(r => r.id === id && isSelectable(r)))))
      }
    } catch {
      toast({ title: "Error", description: "Failed to load pending commitments.", variant: "destructive" })
    } finally {
      setIsLoadingPending(false)
    }
  }, [toast])

  const loadHistory = useCallback(async () => {
    setIsLoadingHistory(true)
    try {
      const res = await commitmentPunchApi.getPending({ tab: "history", limit: 500 })
      if (res.success) setHistoryList(res.data?.commitments || [])
    } catch {
      toast({ title: "Error", description: "Failed to load commitment history.", variant: "destructive" })
    } finally {
      setIsLoadingHistory(false)
    }
  }, [toast])

  // All requests are loaded once; the status filter is applied on screen
  const loadExcessRequests = useCallback(async () => {
    setIsLoadingExcess(true)
    try {
      const res = await commitmentPunchApi.getExcessRequests()
      if (res.success) {
        setExcessRequests(res.data?.requests || [])
        setCanApproveExcess(!!res.data?.can_approve)
      }
    } catch {
      // The approvals list is secondary — keep the page usable if it fails
    } finally {
      setIsLoadingExcess(false)
    }
  }, [])

  useEffect(() => { loadPending() }, [loadPending])
  useEffect(() => { if (activeTab === "history") loadHistory() }, [activeTab, loadHistory])
  useEffect(() => { loadExcessRequests() }, [loadExcessRequests])
  useEffect(() => { if (activeTab === "approvals") loadExcessRequests() }, [activeTab, loadExcessRequests])

  const refreshAll = () => { loadPending(); loadExcessRequests(); if (activeTab === "history") loadHistory() }

  const pendingExcessCount = excessRequests.filter(r => r.status === "Pending").length
  const filteredExcessRequests = excessStatusFilter === "all"
    ? excessRequests
    : excessRequests.filter(r => r.status === excessStatusFilter)

  const submitReview = async () => {
    if (!reviewTarget) return
    const { req, action } = reviewTarget
    if (action === "reject" && !reviewRemarks.trim()) {
      toast({ title: "Remarks required", description: "Enter the reason for rejection.", variant: "destructive" })
      return
    }
    setIsReviewing(true)
    try {
      const res = action === "approve"
        ? await commitmentPunchApi.approveExcessRequest(req.id, { remarks: reviewRemarks.trim() })
        : await commitmentPunchApi.rejectExcessRequest(req.id, { remarks: reviewRemarks.trim() })
      if (res.success) {
        toast({ title: action === "approve" ? "✅ Approved" : "Request rejected", description: res.message })
        setReviewTarget(null)
        setReviewRemarks("")
      } else {
        toast({ title: "Error", description: res.message || "Could not update the request.", variant: "destructive" })
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "Could not update the request.", variant: "destructive" })
    } finally {
      setIsReviewing(false)
      loadExcessRequests()
      loadPending()
    }
  }

  // ── Fetch commitment details for popup ─────────────────────────────────────
  const openDetails = async (row: PendingCommitment, e: React.MouseEvent) => {
    e.stopPropagation()
    setDetailsRow(row)
    setDetailsData(null)
    setIsDetailsOpen(true)
    setIsLoadingDetails(true)
    try {
      const res = await commitmentPunchApi.getDetails(row.id)
      if (res.success) setDetailsData(res.data)
    } catch {
      toast({ title: "Error", description: "Failed to load commitment details.", variant: "destructive" })
    } finally {
      setIsLoadingDetails(false)
    }
  }

  // Auto-fill Start Date to today and End Date to +7 when Process dialog opens
  useEffect(() => {
    if (isProcessOpen && !processStartDate) {
      const today = new Date().toISOString().split("T")[0]
      const end = new Date()
      end.setDate(end.getDate() + 7)
      const endDate = end.toISOString().split("T")[0]
      setProcessStartDate(today)
      setProcessEndDate(endDate)
    }
  }, [isProcessOpen])

  // Auto-select Reliance customer when Add Commitment dialog opens
  useEffect(() => {
    if (isAddOpen && !partyName) {
      const relianceName = "Reliance Consumer Products Limited"
      setPartyName(relianceName)
      // Fetch customer details from API to auto-fill contact info
      customerApi.getAll({ search: "Reliance", limit: 30 }).then((res: any) => {
        const items = res.success ? (res.data.customers || (Array.isArray(res.data) ? res.data : [])) : []
        const found = items.find((c: any) =>
          (c.customer_name || "").toLowerCase().includes("reliance consumer products")
        ) || items.find((c: any) =>
          (c.customer_name || "").toLowerCase().includes("reliance")
        )
        if (found) {
          setContactPerson(found.contact_person || "")
          setWhatsappNo(found.contact || "")
          const parts = [found.address_line_1, found.address_line_2, found.state, found.pincode].filter(Boolean)
          setCustomerAddress(parts.join(", "))
          // Cache it too
          setCustomerList((prev: any[]) => {
            const exists = prev.find((c: any) => c.id === found.id)
            return exists ? prev : [...prev, found]
          })
        }
      }).catch(() => { })
    }
  }, [isAddOpen])

  // ── Customer / Broker / Salesperson fetch callbacks ─────────
  const fetchCustomerOptions = useCallback(async (search: string, page: number) => {
    try {
      const res = await customerApi.getAll({ search: search || "Reliance", page, limit: 30 })
      const items = res.success ? (res.data.customers || (Array.isArray(res.data) ? res.data : [])) : []
      const seen = new Map<string, boolean>()
      const options = items
        .filter((c: any) => (c.customer_name || "").toLowerCase().includes("reliance"))
        .map((c: any) => ({ value: c.customer_name, label: c.customer_name, original: c }))
        .filter((o: any) => {
          if (!o.value || seen.has(o.value)) return false
          seen.set(o.value, true)
          return true
        })
      // Update customer list for auto-fill
      setCustomerList((prev: any[]) => {
        const newItems = items.filter((c: any) => !prev.find((p: any) => p.id === c.id))
        return newItems.length ? [...prev, ...newItems] : prev
      })
      return { options, hasMore: false }
    } catch { return { options: [], hasMore: false } }
  }, [])


  const fetchBrokerOptions = useCallback(async (search: string, page: number) => {
    try {
      const res = await brokerApi.getAll({ search, page, limit: 30 })
      const items = res.success ? (res.data.brokers || (Array.isArray(res.data) ? res.data : [])) : []
      const options = items
        .map((b: any) => { const n = b.salesman_name || b.broker_name || b.name || ""; return { value: n, label: n } })
        .filter((o: any) => o.value)
      return { options, hasMore: options.length === 30 }
    } catch { return { options: [], hasMore: false } }
  }, [])

  const fetchSalespersonOptions = useCallback(async (search: string, page: number) => {
    try {
      const res = await salespersonApi.getAll({ search, page, limit: 30 })
      const items = res.success ? (res.data.salespersons || res.data.brokers || (Array.isArray(res.data) ? res.data : [])) : []
      const options = items
        .map((s: any) => { const n = s.salesman_name || s.salesperson_name || s.name || ""; return { value: n, label: n } })
        .filter((o: any) => o.value)
      return { options, hasMore: options.length === 30 }
    } catch { return { options: [], hasMore: false } }
  }, [])

  const fetchDepoOptions = useCallback(async (search: string, page: number) => {
    try {
      const res = await depotApi.getAll({ search, page, limit: 30 })
      const items = res.success ? (res.data.depots || (Array.isArray(res.data) ? res.data : [])) : []
      const options = items
        .map((d: any) => ({ value: d.depot_name, label: d.depot_name }))
        .filter((o: any) => o.value)
      return { options, hasMore: options.length === 30 }
    } catch { return { options: [], hasMore: false } }
  }, [])

  // Fetch SKU options — only show SKUs with tag = "Yes"
  const fetchSkuOptions = useCallback(async (search: string, _page: number) => {
    try {
      const res = await skuDetailsApi.getAll({ search: search || "", limit: 100 })
      const items = res.success
        ? (res.data.skuDetails || res.data.skus || res.data.sku_details || (Array.isArray(res.data) ? res.data : []))
        : []
      // Only show SKUs with tag_name = "Yes"
      const goodLifeItems = items.filter((s: any) =>
        (s.tag_name || "").toLowerCase() === "yes"
      )
      const seen = new Set<string>()
      const newlyFetched: Record<string, any> = {}
      const options = goodLifeItems
        .map((s: any) => {
          const n = s.sku_name || s.name || ""
          newlyFetched[n] = s
          return { value: n, label: n }
        })
        .filter((o: any) => { if (!o.value || seen.has(o.value)) return false; seen.add(o.value); return true })

      setSkuRegistry(prev => ({ ...prev, ...newlyFetched }))
      return { options, hasMore: false }
    } catch { return { options: [], hasMore: false } }
  }, [])

  // ── Checkbox selection ──────────────────────────────────────
  const toggleSelect = (id: number) => {
    const row = pendingList.find(r => r.id === id)
    if (row && !isSelectable(row)) return
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const selectableList = pendingList.filter(isSelectable)
  const toggleSelectAll = () => {
    if (selectableList.length > 0 && selectedIds.size === selectableList.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(selectableList.map(r => r.id)))
    }
  }

  // ── Preclose ────────────────────────────────────────────────
  const precloseRows = pendingList.filter(r => selectedIds.has(r.id))
  const handlePrecloseSubmit = async () => {
    if (!precloseRemarks.trim()) {
      toast({ title: "Remarks required", description: "Please enter the reason for preclose.", variant: "destructive" })
      return
    }
    setIsPreclosing(true)
    const done: string[] = []
    const failed: string[] = []
    for (const row of precloseRows) {
      try {
        const res = await commitmentPunchApi.preclose(row.id, { remarks: precloseRemarks.trim(), username: user?.username || "system" })
        if (res.success) done.push(row.commitment_no)
        else failed.push(`${row.commitment_no}: ${res.message || "failed"}`)
      } catch (e: any) {
        failed.push(`${row.commitment_no}: ${e?.message || "failed"}`)
      }
    }
    setIsPreclosing(false)
    if (done.length) toast({ title: "Preclosed", description: `${done.join(", ")} preclosed successfully.` })
    if (failed.length) toast({ title: "Preclose failed", description: failed.join("\n"), variant: "destructive" })
    setIsPrecloseOpen(false)
    setPrecloseRemarks("")
    setSelectedIds(new Set())
    loadPending()
  }

  // ── Add Commitment helpers ──────────────────────────────────
  const resetAddForm = () => {
    setCommitmentDate(new Date().toISOString().split("T")[0])
    setPartyName("")
    setContactPerson("")
    setWhatsappNo("")
    setCustomerAddress("")
    setBrokerName("")
    setSalespersonName("")
    setOrderType("")
    setTransportType("")
    setRows([{ id: "1", oil_type: "Rice Oil", quantity: "", unit: "Metric Ton", rate: "" }])
  }

  const addRow = () =>
    setRows(prev => [...prev, { id: Math.random().toString(36).substr(2, 9), oil_type: "Rice Oil", quantity: "", unit: "Metric Ton", rate: "" }])

  const removeRow = (id: string) => {
    if (rows.length > 1) setRows(prev => prev.filter(r => r.id !== id))
  }

  const updateRow = (id: string, field: keyof ProductRow, value: string) => {
    setRows(prev => prev.map(r => {
      if (r.id === id) {
        const updated = { ...r, [field]: value };
        // Auto-select unit to Metric Ton when oil type is selected
        if (field === "oil_type" && value) {
          updated.unit = "Metric Ton";
        }
        return updated;
      }
      return r;
    }))
  }

  const handleOrderTypeChange = (val: string) => {
    setOrderType(val)
    setBrokerName("")
    setSalespersonName("")
  }

  // ── Submit Add Commitment ───────────────────────────────────
  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!partyName) { toast({ title: "Validation Error", description: "Customer name is required.", variant: "destructive" }); return }
    if (!commitmentDate) { toast({ title: "Validation Error", description: "Commitment date is required.", variant: "destructive" }); return }
    if (orderType === "broker" && !brokerName) { toast({ title: "Validation Error", description: "Broker name is required.", variant: "destructive" }); return }
    if (orderType === "salesperson" && !salespersonName) { toast({ title: "Validation Error", description: "Salesperson is required.", variant: "destructive" }); return }
    if (rows.some(r => !r.oil_type || !r.quantity || !r.rate)) {
      toast({ title: "Validation Error", description: "Fill Oil Type, Quantity and Rate for all rows.", variant: "destructive" }); return
    }

    setIsSubmitting(true)
    try {
      const payload = {
        commitment_date: commitmentDate,
        party_name: partyName,
        customer_contact_person_name: contactPerson || null,
        whatsapp_no: whatsappNo || null,
        address: customerAddress || null,
        rows: rows.map(r => ({
          oil_type: r.oil_type,
          quantity: parseFloat(r.quantity),
          unit: r.unit || null,
          rate: parseFloat(r.rate),
        })),
      }
      const res = await commitmentPunchApi.create(payload)
      if (res.success) {
        toast({ title: "✅ Commitment Created!", description: `Commitment No: ${res.data?.commitment_no}` })
        resetAddForm()
        setIsAddOpen(false)
        loadPending()
      } else {
        throw new Error(res.message || "Failed to create commitment")
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "Could not save commitment.", variant: "destructive" })
    } finally {
      setIsSubmitting(false)
    }
  }

  // ── SKU row helpers ─────────────────────────────────────────
  const addSkuRow = () =>
    setSkuRows(prev => [...prev, { id: Math.random().toString(36).substr(2, 9), sku: "", qty: "", rate: "" }])

  const removeSkuRow = (id: string) => {
    if (skuRows.length > 1) setSkuRows(prev => prev.filter(r => r.id !== id))
  }

  const updateSkuRow = (id: string, field: keyof SkuRow, value: string) => {
    setSkuRows(prev => prev.map(r => {
      if (r.id === id) {
        const updated = { ...r, [field]: value }

        // Recalculate MT
        const skuData = skuRegistry[field === "sku" ? value : updated.sku]
        if (skuData) {
          const qty = parseFloat(field === "qty" ? value : updated.qty) || 0
          const skuWeight = parseFloat(skuData.sku_weight || 0)
          updated.mt = (skuWeight / 1000) * qty
        }
        return updated
      }
      return r
    }))
  }

  const resetProcess = () => {
    setProcessPoNo("")
    setProcessPoDate("")
    setProcessDeliveryPurpose("week-on-week")
    setProcessDepoName("Banari")
    setProcessAdvancePaymentTaken("NO")
    setProcessAdvancePayment("")
    setProcessPaymentTerms("7days")
    setProcessOrderTypeThrough("")
    setProcessOrderType("regular")
    setProcessStartDate("")
    setProcessEndDate("")
    setProcessActualDeliveryDate("")
    setProcessFuturePeriodDate("")
    setProcessUploadCopy(null)
    setProcessRemarks("")
    setProcessDeliveryDateError("")
    setIsActualDeliveryPickerOpen(false)
    setIsFuturePeriodDatePickerOpen(false)
    setProcessOrderCategory("Sales")
    setSkuRows([{ id: "1", sku: "", qty: "", rate: "", mt: 0 }])
    setExcessReason("")
  }

  // ── Submit Process ──────────────────────────────────────────
  const handleProcessSubmit = async () => {
    if (!processPoNo) { toast({ title: "Validation Error", description: "PO No. is required.", variant: "destructive" }); return }
    if (!processPoDate) { toast({ title: "Validation Error", description: "PO Date is required.", variant: "destructive" }); return }
    if (skuRows.some(r => !r.sku || !r.qty || !r.rate)) {
      toast({ title: "Validation Error", description: "Fill SKU, Qty and Rate for all rows.", variant: "destructive" }); return
    }

    // MT Validation
    const totalReqMt = skuRows.reduce((sum, r) => sum + (r.mt || 0), 0)
    const selectedCm = pendingList.find(p => selectedIds.has(p.id))
    const remainingMt = selectedCm ? (selectedCm.remaining_qty ?? selectedCm.quantity) : 0

    // More than the pending balance → send for approval instead of processing
    const isExcess = totalReqMt > remainingMt + 0.0001
    if (isExcess) {
      if (selectedIds.size !== 1) {
        toast({ title: "Validation Error", description: "Select only one commitment to send an excess-quantity request for approval.", variant: "destructive" })
        return
      }
      if (isProcessExcessOverCap) {
        toast({ title: "Validation Error", description: `Excess of ${processExcessMt.toFixed(4)} MT is more than the allowed ${MAX_EXCESS_PCT}% of the commitment qty (${processMaxExcessMt.toFixed(4)} MT).`, variant: "destructive" })
        return
      }
      if (!excessReason.trim()) {
        toast({ title: "Reason required", description: "Enter the reason for processing more than the commitment pending.", variant: "destructive" })
        return
      }
    }

    setIsProcessing(true)
    try {
      const ids = Array.from(selectedIds)
      let successCount = 0
      let errorMsgs: string[] = []
      let generatedOrderNos: string[] = []

      // Handle SO copy upload if selected
      let uploadedCopyUrl: string | null = null
      if (processUploadCopy) {
        try {
          // @ts-ignore
          const uploadRes = await (await import("@/lib/api-service")).orderApi.uploadFile(processUploadCopy)
          if (uploadRes.success) uploadedCopyUrl = uploadRes.data.url
        } catch { /* ignore upload error */ }
      }

      const buildPayload = (skuRow: SkuRow) => ({
        po_no: processPoNo,
        po_date: processPoDate,
        sku: skuRow.sku,
        sku_quantity: parseFloat(skuRow.qty),
        sku_rate: parseFloat(skuRow.rate),
        order_type: orderType || null,
        transport_type: transportType || null,
        broker_name: orderType === "broker" ? brokerName : null,
        salesperson_name: orderType === "salesperson" ? salespersonName : null,
        order_type_delivery_purpose: processDeliveryPurpose,
        depo_name: processDepoName,
        advance_payment: processAdvancePayment,
        advance_payment_taken: processAdvancePaymentTaken,
        payment_terms: processPaymentTerms,
        is_order_through: processOrderTypeThrough || null,
        order_type_regular_preapproval: processOrderType || null,
        start_date: processStartDate || null,
        end_date: processEndDate || null,
        actual_delivery_date: processActualDeliveryDate || null,
        future_period_date: processFuturePeriodDate || null,
        upload_copy: uploadedCopyUrl,
        remarks: processRemarks || null,
        order_category: processOrderCategory,
        user_id: user?.id || null, // Track acting user's login id (stamps order_punch_user)
      })

      if (isExcess) {
        const res = await commitmentPunchApi.createExcessRequest(ids[0], {
          rows: skuRows.map(buildPayload),
          reason: excessReason.trim(),
        })
        if (res.success) {
          toast({ title: "Sent for approval", description: res.message || "The request has been sent for approval. The order will be created once it is approved." })
          setIsProcessOpen(false)
          setSelectedIds(new Set())
          resetProcess()
          loadPending()
          loadExcessRequests()
        } else {
          toast({ title: "Error", description: res.message || "Could not send the request.", variant: "destructive" })
        }
        return
      }

      for (const id of ids) {
        // For each selected commitment, submit each SKU row as a separate detail record
        for (const skuRow of skuRows) {
          const payload = buildPayload(skuRow)
          const res = await commitmentPunchApi.processCommitment(id, payload)
          if (res.success) {
            successCount++
            if (res.data?.order_no) generatedOrderNos.push(res.data.order_no)
          } else {
            errorMsgs.push(res.message || `Failed for commitment ID ${id}`)
          }
        }
      }

      if (errorMsgs.length > 0) {
        toast({ title: "Partial Error", description: errorMsgs[0], variant: "destructive" })
      } else {
        const orderList = generatedOrderNos.length > 0 ? ` Orders: ${generatedOrderNos.join(", ")}` : ""
        toast({ title: "✅ Processed!", description: `${successCount} order(s) created.${orderList}` })
      }
      setIsProcessOpen(false)
      setSelectedIds(new Set())
      resetProcess()
      loadPending()
    } catch (err: any) {
      toast({ title: "Error", description: err.message || "Could not process commitments.", variant: "destructive" })
    } finally {
      setIsProcessing(false)
    }
  }

  // ═══════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════


  // ── Pending Table Sorting ─────────────────────────────────────
  const [pendingSortField, setPendingSortField] = useState<string>("")
  const [pendingSortDir, setPendingSortDir] = useState<"asc" | "desc">("asc")

  const handlePendingSort = (field: string) => {
    if (pendingSortField === field) {
      setPendingSortDir(prev => prev === "asc" ? "desc" : "asc")
    } else {
      setPendingSortField(field)
      setPendingSortDir("asc")
    }
  }

  const PendingSortIcon = ({ field }: { field: string }) => {
    if (pendingSortField !== field) return <ArrowUpDown className="ml-1 h-3 w-3 text-slate-400 inline" />
    return pendingSortDir === "asc"
      ? <ArrowUp className="ml-1 h-3 w-3 text-blue-600 inline" />
      : <ArrowDown className="ml-1 h-3 w-3 text-blue-600 inline" />
  }

  // Sorts pendingList by any field key
  // Rows of the active tab (Pending / History)
  const isHistory = activeTab === "history"
  const tabList = isHistory ? historyList : pendingList
  const isTabLoading = isHistory ? isLoadingHistory : isLoadingPending

  // Process dialog: is the requested total above the pending of the (first) selected commitment?
  const processTotalMt = skuRows.reduce((sum, r) => sum + (r.mt || 0), 0)
  const processSelectedCm = pendingList.find(p => selectedIds.has(p.id))
  const processRemainingMt = processSelectedCm ? Number(processSelectedCm.remaining_qty ?? processSelectedCm.quantity) : 0
  const isProcessExcess = !!processSelectedCm && processTotalMt > processRemainingMt + 0.0001
  const processExcessMt = Math.max(processTotalMt - Math.max(processRemainingMt, 0), 0)
  const processMaxExcessMt = processSelectedCm ? Number(processSelectedCm.quantity || 0) * MAX_EXCESS_PCT / 100 : 0
  const isProcessExcessOverCap = isProcessExcess && processExcessMt > processMaxExcessMt + 0.0001

  const sortedPendingList = useMemo(() => {
    if (!pendingSortField || !tabList || tabList.length === 0) return tabList
    return [...tabList].sort((a: any, b: any) => {
      const aVal = String(a[pendingSortField] ?? "").toLowerCase()
      const bVal = String(b[pendingSortField] ?? "").toLowerCase()
      if (aVal < bVal) return pendingSortDir === "asc" ? -1 : 1
      if (aVal > bVal) return pendingSortDir === "asc" ? 1 : -1
      return 0
    })
  }, [tabList, pendingSortField, pendingSortDir])

  const [visibleColumns] = usePersistedColumns("commitment-punch", PAGE_COLUMNS.map(c => c.id))
  const [columnOrder, setColumnOrder] = useColumnOrder("commitment-punch", PAGE_COLUMNS.map(c => c.id))
  const orderedVisibleCols = useMemo(() =>
    columnOrder
      .map(id => PAGE_COLUMNS.find(c => c.id === id))
      .filter((c): c is typeof PAGE_COLUMNS[number] => !!c && (visibleColumns.includes(c.id as ColId) || ALWAYS_SHOWN_COLS.includes(c.id as ColId)))
      .filter(c => !(isHistory && HISTORY_HIDDEN_COLS.includes(c.id as ColId))),
    [columnOrder, visibleColumns, isHistory]
  )
  // Put the dragged columns in their new order; every other column keeps its place
  const handleColumnReorder = useCallback((newVisibleOrder: string[]) => {
    const moved = new Set(newVisibleOrder)
    let k = 0
    const merged = columnOrder.map(id => (moved.has(id) ? newVisibleOrder[k++] : id))
    setColumnOrder([...merged, ...newVisibleOrder.slice(k)])
  }, [columnOrder, setColumnOrder])

  // Sort-field mapping: column id → pending sort key
  const COL_SORT_FIELD: Partial<Record<ColId, string>> = {
    commitment_no:   "commitment_no",
    commitment_date: "date",
    party_name:      "customer_name",
    oil_type:        "oil_type",
    rate:            "rate",
    quantity:        "qty",
  }
  const RIGHT_ALIGN_COLS: ColId[] = ["rate", "quantity", "processed_qty", "delivery_qty", "po_pending_qty", "po_preclose_qty", "remaining_qty", "preclose_qty"]

  const renderCell = (row: PendingCommitment, colId: ColId) => {
    switch (colId) {
      case "commitment_no":
        return (
          <TableCell key={colId} className="font-mono font-semibold text-blue-700">
            {row.commitment_no}
            {row.status === "Approval Pending" && <ApprovalPendingTag mt={row.pending_excess_mt} />}
          </TableCell>
        )
      case "commitment_date":
        return <TableCell key={colId}>{row.commitment_date ? new Date(row.commitment_date).toLocaleDateString("en-IN") : "—"}</TableCell>
      case "party_name":
        return <TableCell key={colId} className="font-medium">{row.party_name}</TableCell>
      case "oil_type":
        return <TableCell key={colId}><Badge variant="outline" className="text-xs">{row.oil_type || "—"}</Badge></TableCell>
      case "rate":
        return <TableCell key={colId} className="text-right font-mono">₹{row.rate ?? "—"}</TableCell>
      case "quantity":
        return <TableCell key={colId} className="text-right font-mono">{row.quantity ?? "—"}</TableCell>
      case "processed_qty":
        return (
          <TableCell key={colId} className="text-right font-mono text-blue-600 font-semibold">
            {Number(row.processed_qty || 0) > 0 ? (
              <button onClick={(e) => openDetails(row, e)} className="text-blue-600 underline hover:text-blue-800 font-semibold font-mono cursor-pointer bg-transparent border-none p-0">
                {Number(row.processed_qty || 0).toFixed(4)}
              </button>
            ) : (
              <span className="text-slate-400">0.0000</span>
            )}
          </TableCell>
        )
      case "delivery_qty":
        return <TableCell key={colId} className="text-right font-mono text-purple-600 font-semibold">{Number(row.delivery_qty || 0).toFixed(4)}</TableCell>
      case "po_pending_qty":
        return <TableCell key={colId} className="text-right font-mono text-amber-600 font-semibold">{Number(row.po_pending_qty || 0).toFixed(4)}</TableCell>
      case "po_preclose_qty":
        return <TableCell key={colId} className="text-right font-mono text-red-600 font-semibold">{Number(row.po_preclose_qty || 0).toFixed(4)}</TableCell>
      case "remaining_qty":
        return <TableCell key={colId} className="text-right font-mono text-emerald-600 font-bold">{Number(row.remaining_qty ?? row.quantity).toFixed(4)}</TableCell>
      case "preclose_qty":
        return <TableCell key={colId} className="text-right font-mono text-red-600 font-semibold" title={row.preclose_remarks || undefined}>{Number(row.preclose_qty || 0).toFixed(4)}</TableCell>
      default:
        return null
    }
  }

  return (
    <div className="p-3 sm:p-6 max-w-full space-y-4 sm:space-y-6" suppressHydrationWarning>

      {/* ── Page Header ── */}
      <div className="flex flex-col gap-4 sm:flex-row sm:justify-between sm:items-center">
        <div className="flex items-start gap-3 min-w-0">
          <SidebarTrigger className="-ml-1" />
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Commitment Punch</h1>
            <p className="text-sm sm:text-base text-muted-foreground">Manage and process customer oil commitments.</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
          <Button variant="outline" size="sm" onClick={refreshAll} disabled={isTabLoading} className="w-full sm:w-auto">
            <RefreshCw className={`h-4 w-4 mr-1 ${isTabLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            className="w-full gap-2 bg-blue-600 hover:bg-blue-700 sm:w-auto"
            onClick={() => { resetAddForm(); setIsAddOpen(true) }}
          >
            <Plus className="h-4 w-4" />
            <span className="truncate">Add Commitment</span>
          </Button>
        </div>
      </div>

      {/* ── Pending Commitments Table ── */}
      <Card>
        <CardHeader className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <CardTitle>Commitment Name</CardTitle>
            <CardDescription>
              {activeTab === "approvals"
                ? `Requests to process more than the commitment pending (${filteredExcessRequests.length} record${filteredExcessRequests.length !== 1 ? "s" : ""})`
                : isHistory
                ? `Showing fully closed commitments (${tabList.length} record${tabList.length !== 1 ? "s" : ""})`
                : `Showing pending commitments (${tabList.length} record${tabList.length !== 1 ? "s" : ""})`}
            </CardDescription>
            <div className="mt-3 inline-flex rounded-lg border bg-slate-50 p-1">
              {(["pending", "history", "approvals"] as const).map(t => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setActiveTab(t)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-sm font-semibold transition-colors ${activeTab === t ? "bg-white text-blue-700 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
                >
                  {t === "pending" ? "Pending" : t === "history" ? "History" : "Excess Approvals"}
                  {t === "approvals" && pendingExcessCount > 0 && (
                    <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">{pendingExcessCount}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
          {activeTab === "approvals" && (
            <div className="flex items-center gap-2">
              <Select value={excessStatusFilter} onValueChange={v => setExcessStatusFilter(v as typeof excessStatusFilter)}>
                <SelectTrigger className="h-9 w-[150px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Pending">Pending</SelectItem>
                  <SelectItem value="Approved">Approved</SelectItem>
                  <SelectItem value="Rejected">Rejected</SelectItem>
                  <SelectItem value="all">All</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" className="h-9 gap-2" onClick={loadExcessRequests} disabled={isLoadingExcess}>
                <RefreshCw className={`h-4 w-4 ${isLoadingExcess ? "animate-spin" : ""}`} /> Refresh
              </Button>
            </div>
          )}
          {activeTab === "pending" && selectedIds.size > 0 && (
            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <Button
                variant="outline"
                className="w-full gap-2 border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 sm:w-auto"
                onClick={() => { setPrecloseRemarks(""); setIsPrecloseOpen(true) }}
              >
                <XCircle className="h-4 w-4" />
                Preclose ({selectedIds.size})
              </Button>
              <Button
                className="w-full gap-2 bg-emerald-600 hover:bg-emerald-700 sm:w-auto"
                onClick={() => setIsProcessOpen(true)}
              >
                <ChevronRight className="h-4 w-4" />
                Process ({selectedIds.size} selected)
              </Button>
            </div>
          )}
        </CardHeader>
        {activeTab === "approvals" ? (
        <CardContent className="p-0">
          {!canApproveExcess && pendingExcessCount > 0 && (
            <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-800">
              Pending requests are waiting for an approver. You can track them here; only users with approval permission can approve or reject.
            </p>
          )}
          <div className="overflow-x-auto rounded-b-xl">
            <Table>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="whitespace-nowrap">Requested On</TableHead>
                  <TableHead className="whitespace-nowrap">Commitment No.</TableHead>
                  <TableHead className="whitespace-nowrap">Customer Name</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Commitment Qty (MT)</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Pending at Request (MT)</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Requested (MT)</TableHead>
                  <TableHead className="whitespace-nowrap text-right">Excess (MT)</TableHead>
                  <TableHead className="whitespace-nowrap">SKU Details</TableHead>
                  <TableHead className="whitespace-nowrap">Requested By</TableHead>
                  <TableHead className="min-w-[180px]">Reason</TableHead>
                  <TableHead className="whitespace-nowrap text-center">Status</TableHead>
                  <TableHead className="whitespace-nowrap">Reviewed By</TableHead>
                  <TableHead className="min-w-[160px]">Review Remarks</TableHead>
                  <TableHead className="whitespace-nowrap">Order No.</TableHead>
                  {canApproveExcess && <TableHead className="whitespace-nowrap text-center">Action</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoadingExcess && excessRequests.length === 0 ? (
                  [...Array(3)].map((_, i) => (
                    <TableRow key={i} className="opacity-40">
                      {[...Array(canApproveExcess ? 15 : 14)].map((__, j) => (
                        <TableCell key={j}><div className="h-4 w-full bg-slate-200 animate-pulse rounded" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : filteredExcessRequests.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={canApproveExcess ? 15 : 14} className="text-center py-16 text-muted-foreground">
                      <div className="flex flex-col items-center gap-2">
                        <CheckCircle2 className="h-10 w-10 text-slate-300" />
                        <p className="font-medium">No {excessStatusFilter === "all" ? "" : excessStatusFilter.toLowerCase() + " "}excess requests</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredExcessRequests.map(req => (
                    <TableRow key={req.id} className={req.status === "Pending" ? "bg-amber-50/40" : ""}>
                      <TableCell className="whitespace-nowrap text-xs text-slate-600">{fmtDateTime(req.requested_at)}</TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-sm font-semibold text-blue-700">{req.commitment_no}</TableCell>
                      <TableCell className="min-w-[160px] text-sm">{req.party_name || "—"}<div className="text-xs text-slate-400">{req.oil_type}</div></TableCell>
                      <TableCell className="text-right font-mono text-sm">{fmtMt(req.commitment_qty)}</TableCell>
                      <TableCell className="text-right font-mono text-sm text-emerald-700">{fmtMt(req.pending_mt_at_request)}</TableCell>
                      <TableCell className="text-right font-mono text-sm font-semibold">{fmtMt(req.requested_mt)}</TableCell>
                      <TableCell className="text-right font-mono text-sm font-bold text-amber-700">+{fmtMt(req.excess_mt)}</TableCell>
                      <TableCell className="min-w-[180px] text-xs">
                        {(req.rows || []).map((r, i) => (
                          <div key={i} className="whitespace-nowrap">{r.sku} × {r.sku_quantity}{r._mt !== undefined ? <span className="text-slate-400"> ({Number(r._mt).toFixed(4)} MT)</span> : null}</div>
                        ))}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{req.requested_by || "—"}</TableCell>
                      <TableCell className="text-sm text-slate-700">{req.reason || "—"}</TableCell>
                      <TableCell className="text-center"><StatusBadge status={req.status} /></TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {req.reviewed_by || "—"}
                        {req.reviewed_at && <div className="text-xs text-slate-400">{fmtDateTime(req.reviewed_at)}</div>}
                      </TableCell>
                      <TableCell className="text-sm text-slate-700">{req.review_remarks || "—"}</TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs">{req.order_nos?.length ? req.order_nos.join(", ") : "—"}</TableCell>
                      {canApproveExcess && (
                        <TableCell className="whitespace-nowrap text-center">
                          {req.status === "Pending" ? (
                            <div className="flex justify-center gap-2">
                              <Button size="sm" className="h-8 bg-emerald-600 hover:bg-emerald-700" onClick={() => { setReviewRemarks(""); setReviewTarget({ req, action: "approve" }) }}>Approve</Button>
                              <Button size="sm" variant="outline" className="h-8 border-red-200 text-red-700 hover:bg-red-50" onClick={() => { setReviewRemarks(""); setReviewTarget({ req, action: "reject" }) }}>Reject</Button>
                            </div>
                          ) : <span className="text-xs text-slate-400">—</span>}
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
        ) : (
        <CardContent className="p-0">
          <div className="hidden overflow-x-auto rounded-b-xl md:block">
            <Table>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="w-[48px] text-center">
                    <Checkbox
                      checked={!isHistory && selectableList.length > 0 && selectedIds.size === selectableList.length}
                      onCheckedChange={toggleSelectAll}
                      disabled={isHistory || selectableList.length === 0}
                    />
                  </TableHead>
                  <ColumnDragProvider columnIds={orderedVisibleCols.map(c => c.id)} onReorder={handleColumnReorder} disabled={!isAdmin && !isFeatureEnabled('can_reorder_columns')}>
                    {orderedVisibleCols.map(col => {
                      const sf = COL_SORT_FIELD[col.id]
                      const isRight = RIGHT_ALIGN_COLS.includes(col.id)
                      return (
                        <SortableTableHead
                          key={col.id}
                          id={col.id}
                          className={`whitespace-nowrap${sf ? " cursor-pointer select-none hover:text-blue-600 transition-colors" : ""}${isRight ? " text-right" : ""}`}
                          onClick={sf ? () => handlePendingSort(sf) : undefined}
                        >
                          {col.label}{sf && <PendingSortIcon field={sf} />}
                        </SortableTableHead>
                      )
                    })}
                  </ColumnDragProvider>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isTabLoading ? (
                  [...Array(4)].map((_, i) => (
                    <TableRow key={i} className="opacity-40">
                      {[...Array(orderedVisibleCols.length + 1)].map((__, j) => (
                        <TableCell key={j}><div className="h-4 w-full bg-slate-200 animate-pulse rounded" /></TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : tabList.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={orderedVisibleCols.length + 1} className="text-center py-16 text-muted-foreground">
                      <div className="flex flex-col items-center gap-2">
                        <CheckCircle2 className="h-10 w-10 text-slate-300" />
                        <p className="font-medium">{isHistory ? "No closed commitments yet" : "No pending commitments"}</p>
                        {!isHistory && <p className="text-sm text-slate-400">Click "Add Commitment" to create one.</p>}
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedPendingList.map(row => {
                    const selectable = !isHistory && isSelectable(row)
                    return (
                    <TableRow
                      key={row.id}
                      className={`transition-colors ${selectable ? "hover:bg-slate-50 cursor-pointer" : "bg-slate-50/60"} ${selectedIds.has(row.id) ? "bg-blue-50 hover:bg-blue-50" : ""}`}
                      onClick={() => selectable && toggleSelect(row.id)}
                    >
                      <TableCell className="text-center" onClick={e => e.stopPropagation()}>
                        <Checkbox
                          checked={selectedIds.has(row.id)}
                          onCheckedChange={() => toggleSelect(row.id)}
                          disabled={!selectable}
                        />
                      </TableCell>
                      {orderedVisibleCols.map(col => renderCell(row, col.id))}
                    </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          </div>

          <div className="space-y-3 p-3 md:hidden">
            {isTabLoading ? (
              [...Array(4)].map((_, i) => (
                <div key={i} className="rounded-lg border p-4 space-y-3 opacity-60">
                  <div className="h-4 w-32 bg-slate-200 animate-pulse rounded" />
                  <div className="grid grid-cols-2 gap-3">
                    {[...Array(6)].map((__, j) => (
                      <div key={j} className="h-10 bg-slate-100 animate-pulse rounded" />
                    ))}
                  </div>
                </div>
              ))
            ) : tabList.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                <div className="flex flex-col items-center gap-2">
                  <CheckCircle2 className="h-10 w-10 text-slate-300" />
                  <p className="font-medium">{isHistory ? "No closed commitments yet" : "No pending commitments"}</p>
                  {!isHistory && <p className="text-sm text-slate-400">Click "Add Commitment" to create one.</p>}
                </div>
              </div>
            ) : (
              tabList.map(row => (
                <div
                  key={row.id}
                  className={`rounded-lg border p-4 transition-colors ${selectedIds.has(row.id) ? "border-blue-200 bg-blue-50" : !isHistory && isSelectable(row) ? "bg-white" : "bg-slate-50"}`}
                  onClick={() => !isHistory && isSelectable(row) && toggleSelect(row.id)}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-bold text-blue-700 break-words">{row.commitment_no}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {row.commitment_date ? new Date(row.commitment_date).toLocaleDateString("en-IN") : "—"}
                      </p>
                      {row.status === "Approval Pending" && <div className="mt-1"><ApprovalPendingTag mt={row.pending_excess_mt} /></div>}
                    </div>
                    <div onClick={e => e.stopPropagation()}>
                      <Checkbox
                        checked={selectedIds.has(row.id)}
                        onCheckedChange={() => toggleSelect(row.id)}
                        disabled={isHistory || !isSelectable(row)}
                      />
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Customer Name</p>
                    <p className="text-sm font-semibold text-slate-800 break-words">{row.party_name || "—"}</p>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Oil Type</p>
                      <Badge variant="outline" className="mt-1 text-[10px]">{row.oil_type || "—"}</Badge>
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Rate</p>
                      <p className="mt-1 font-mono font-semibold">₹{row.rate ?? "—"}</p>
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Qty (MT)</p>
                      <p className="mt-1 font-mono font-semibold">{row.quantity ?? "—"}</p>
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">PO Raised</p>
                      {Number(row.processed_qty || 0) > 0 ? (
                        <button
                          onClick={(e) => openDetails(row, e)}
                          className="mt-1 text-blue-600 underline hover:text-blue-800 font-semibold font-mono bg-transparent border-none p-0"
                        >
                          {Number(row.processed_qty || 0).toFixed(4)}
                        </button>
                      ) : (
                        <p className="mt-1 font-mono text-slate-400">0.0000</p>
                      )}
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Delivery Qty</p>
                      <p className="mt-1 font-mono font-semibold text-purple-600">{Number(row.delivery_qty || 0).toFixed(4)}</p>
                    </div>
                    {!isHistory && (
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">PO Pending</p>
                      <p className="mt-1 font-mono font-semibold text-amber-600">{Number(row.po_pending_qty || 0).toFixed(4)}</p>
                    </div>
                    )}
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Pre-close PO</p>
                      <p className="mt-1 font-mono font-semibold text-red-600">{Number(row.po_preclose_qty || 0).toFixed(4)}</p>
                    </div>
                    <div className="rounded-md bg-slate-50 p-2">
                      <p className="text-[10px] font-bold uppercase text-slate-400">Pre-close Commitment</p>
                      <p className="mt-1 font-mono font-semibold text-red-600">{Number(row.preclose_qty || 0).toFixed(4)}</p>
                    </div>
                  </div>
                  {!isHistory && (
                  <div className="mt-3 rounded-md bg-emerald-50 p-2">
                    <p className="text-[10px] font-bold uppercase text-emerald-700">Commitment Pending (MT)</p>
                    <p className="mt-1 font-mono text-base font-bold text-emerald-700">{Number(row.remaining_qty ?? row.quantity).toFixed(4)}</p>
                  </div>
                  )}
                </div>
              ))
            )}
          </div>
        </CardContent>
        )}
      </Card>

      {/* ═══════════════════════════════════════════════════════
          APPROVE / REJECT EXCESS REQUEST DIALOG
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={!!reviewTarget} onOpenChange={open => { if (!open && !isReviewing) setReviewTarget(null) }}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[560px] max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>{reviewTarget?.action === "approve" ? "Approve Excess Quantity" : "Reject Excess Quantity"}</DialogTitle>
            <DialogDescription>
              {reviewTarget?.action === "approve"
                ? "On approval the order(s) below are created and move to the next stage like a normal commitment process."
                : "The request will be closed and no order will be created."}
            </DialogDescription>
          </DialogHeader>
          {reviewTarget && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 rounded-lg border bg-slate-50 p-3 text-sm sm:grid-cols-3">
                <div><p className="text-xs text-slate-500">Commitment No.</p><p className="font-mono font-semibold text-blue-700">{reviewTarget.req.commitment_no}</p></div>
                <div className="col-span-1 sm:col-span-2"><p className="text-xs text-slate-500">Customer</p><p className="font-semibold">{reviewTarget.req.party_name}</p></div>
                <div><p className="text-xs text-slate-500">Pending at Request</p><p className="font-mono font-semibold text-emerald-700">{fmtMt(reviewTarget.req.pending_mt_at_request)} MT</p></div>
                <div><p className="text-xs text-slate-500">Requested</p><p className="font-mono font-semibold">{fmtMt(reviewTarget.req.requested_mt)} MT</p></div>
                <div><p className="text-xs text-slate-500">Excess</p><p className="font-mono font-bold text-amber-700">+{fmtMt(reviewTarget.req.excess_mt)} MT</p></div>
                <div className="col-span-2 sm:col-span-3"><p className="text-xs text-slate-500">SKU</p>
                  {(reviewTarget.req.rows || []).map((r, i) => <p key={i} className="text-xs">{r.sku} × {r.sku_quantity}{r.sku_rate ? ` @ ${r.sku_rate}` : ""}</p>)}
                </div>
                <div className="col-span-2 sm:col-span-3"><p className="text-xs text-slate-500">Requested by {reviewTarget.req.requested_by || "—"} · {fmtDateTime(reviewTarget.req.requested_at)}</p><p className="text-sm">{reviewTarget.req.reason}</p></div>
              </div>
              <div>
                <Label className="text-xs text-slate-500">Remarks {reviewTarget.action === "reject" && <span className="text-red-500">*</span>}</Label>
                <Textarea
                  value={reviewRemarks}
                  onChange={e => setReviewRemarks(e.target.value)}
                  placeholder={reviewTarget.action === "reject" ? "Reason for rejection (required)" : "Approval remarks (optional)"}
                  className="mt-1"
                  rows={3}
                />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setReviewTarget(null)} disabled={isReviewing}>Cancel</Button>
            {reviewTarget?.action === "approve" ? (
              <Button className="bg-emerald-600 hover:bg-emerald-700" onClick={submitReview} disabled={isReviewing}>
                {isReviewing ? "Approving…" : "Approve & Create Order"}
              </Button>
            ) : (
              <Button className="bg-red-600 hover:bg-red-700" onClick={submitReview} disabled={isReviewing || !reviewRemarks.trim()}>
                {isReviewing ? "Rejecting…" : "Reject"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══════════════════════════════════════════════════════
          PRECLOSE COMMITMENT DIALOG
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={isPrecloseOpen} onOpenChange={open => { if (!isPreclosing) setIsPrecloseOpen(open) }}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[520px] max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Preclose Commitment</DialogTitle>
            <DialogDescription>
              The pending commitment quantity below will be closed. A preclosed commitment cannot be processed again.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {precloseRows.map(row => (
              <div key={row.id} className="grid grid-cols-1 gap-2 rounded-lg border bg-slate-50 p-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs text-slate-500">Commitment No.</Label>
                  <p className="font-mono text-sm font-semibold text-blue-700">{row.commitment_no}</p>
                  <p className="text-xs text-slate-500 truncate">{row.party_name} · {row.oil_type}</p>
                </div>
                <div>
                  <Label className="text-xs text-slate-500">Commitment Pending (MT)</Label>
                  <Input value={Number(row.remaining_qty ?? row.quantity).toFixed(4)} readOnly className="mt-1 h-9 bg-white font-mono font-bold text-emerald-700" />
                </div>
              </div>
            ))}
            <div>
              <Label className="text-xs text-slate-500">Remarks <span className="text-red-500">*</span></Label>
              <Textarea
                value={precloseRemarks}
                onChange={e => setPrecloseRemarks(e.target.value)}
                placeholder="Reason for preclose (required)"
                className="mt-1"
                rows={3}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setIsPrecloseOpen(false)} disabled={isPreclosing}>Cancel</Button>
            <Button className="bg-red-600 hover:bg-red-700" onClick={handlePrecloseSubmit} disabled={isPreclosing || precloseRows.length === 0 || !precloseRemarks.trim()}>
              {isPreclosing ? "Preclosing…" : `Preclose (${precloseRows.length})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══════════════════════════════════════════════════════
          ADD COMMITMENT DIALOG
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={isAddOpen} onOpenChange={open => { setIsAddOpen(open); if (!open) resetAddForm() }}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[700px] max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Add Commitment</DialogTitle>
            <DialogDescription>Enter commitment details. A unique Commitment No. will be auto-generated.</DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAddSubmit} className="space-y-5" suppressHydrationWarning>
            {/* Row 1 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="d-commitmentDate">Commitment Date <span className="text-red-500">*</span></Label>
                <Input id="d-commitmentDate" type="date" value={commitmentDate} onChange={e => setCommitmentDate(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Customer Name <span className="text-red-500">*</span></Label>
                <AsyncCombobox
                  fetchOptions={fetchCustomerOptions}
                  value={partyName}
                  onValueChange={setPartyName}
                  onSelectOption={(opt: any) => {
                    if (opt.original) {
                      setCustomerList((prev: any[]) => {
                        const exists = prev.find((c: any) => c.id === opt.original.id)
                        return exists ? prev : [...prev, opt.original]
                      })
                      const c = opt.original
                      setContactPerson(c.contact_person || "")
                      setWhatsappNo(c.contact || "")
                      const parts = [c.address_line_1, c.address_line_2, c.state, c.pincode].filter(Boolean)
                      setCustomerAddress(parts.join(", "))
                    }
                  }}
                  placeholder="Select customer"
                  searchPlaceholder="Search customer..."
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="d-contactPerson">Contact Person Name</Label>
                <Input id="d-contactPerson" disabled placeholder="Enter contact person" value={contactPerson} onChange={e => setContactPerson(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="d-whatsapp">WhatsApp No.</Label>
                <Input id="d-whatsapp" disabled placeholder="Enter WhatsApp number" value={whatsappNo} onChange={e => setWhatsappNo(e.target.value)} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="d-address">Customer Address</Label>
                <Input id="d-address" disabled placeholder="Enter full address" value={customerAddress} onChange={e => setCustomerAddress(e.target.value)} />
              </div>
            </div>

            {/* Product rows */}
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Label className="text-base font-semibold">Oil / Product Details</Label>
                <Button type="button" variant="outline" size="sm" onClick={addRow} className="w-full gap-1 sm:w-auto">
                  <Plus className="h-3 w-3" /> Add Row
                </Button>
              </div>

              <div className="hidden rounded-lg border overflow-hidden sm:block">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b">
                    <tr>
                      <th className="w-8 text-center py-2 px-2 font-medium text-slate-600">#</th>
                      <th className="py-2 px-3 text-left font-medium text-slate-600">Oil Type *</th>
                      <th className="py-2 px-3 text-left font-medium text-slate-600">Quantity *</th>
                      <th className="py-2 px-3 text-left font-medium text-slate-600">Unit</th>
                      <th className="py-2 px-3 text-left font-medium text-slate-600">Rate (PMT) *</th>
                      <th className="w-10"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, idx) => (
                      <tr key={row.id} className="border-b last:border-0">
                        <td className="text-center py-2 px-2 text-xs font-bold text-slate-400">{String.fromCharCode(65 + idx)}</td>
                        <td className="py-1.5 px-2">
                          <Select value={row.oil_type} onValueChange={v => updateRow(row.id, "oil_type", v)}>
                            <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select oil" /></SelectTrigger>
                            <SelectContent>
                              {OIL_TYPES.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="py-1.5 px-2">
                          <Input type="number" min="0" step="0.0001" value={row.quantity} onChange={e => updateRow(row.id, "quantity", e.target.value)} placeholder="0.0000" className="h-8 text-sm" />
                        </td>
                        <td className="py-1.5 px-2">
                          <Input type="text" value={row.unit} onChange={e => updateRow(row.id, "unit", e.target.value)} placeholder="e.g. Ltr" className="h-8 text-sm" />
                        </td>
                        <td className="py-1.5 px-2">
                          <Input type="number" min="0" step="0.01" value={row.rate} onChange={e => updateRow(row.id, "rate", e.target.value)} placeholder="₹ 0.00" className="h-8 text-sm" />
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-red-400 hover:text-red-600 hover:bg-red-50" onClick={() => removeRow(row.id)} disabled={rows.length === 1}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-3 sm:hidden">
                {rows.map((row, idx) => (
                  <div key={row.id} className="rounded-lg border p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Row {String.fromCharCode(65 + idx)}</p>
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-red-400 hover:text-red-600 hover:bg-red-50" onClick={() => removeRow(row.id)} disabled={rows.length === 1}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="space-y-2">
                      <Label>Oil Type *</Label>
                      <Select value={row.oil_type} onValueChange={v => updateRow(row.id, "oil_type", v)}>
                        <SelectTrigger className="h-9"><SelectValue placeholder="Select oil" /></SelectTrigger>
                        <SelectContent>
                          {OIL_TYPES.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-1 gap-3">
                      <div className="space-y-2">
                        <Label>Quantity *</Label>
                        <Input type="number" min="0" step="0.0001" value={row.quantity} onChange={e => updateRow(row.id, "quantity", e.target.value)} placeholder="0.0000" />
                      </div>
                      <div className="space-y-2">
                        <Label>Unit</Label>
                        <Input type="text" value={row.unit} onChange={e => updateRow(row.id, "unit", e.target.value)} placeholder="e.g. Ltr" />
                      </div>
                      <div className="space-y-2">
                        <Label>Rate (PMT) *</Label>
                        <Input type="number" min="0" step="0.01" value={row.rate} onChange={e => updateRow(row.id, "rate", e.target.value)} placeholder="₹ 0.00" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" onClick={() => setIsAddOpen(false)} disabled={isSubmitting} className="w-full sm:w-auto">Cancel</Button>
              <Button type="submit" disabled={isSubmitting} className="w-full gap-2 bg-blue-600 hover:bg-blue-700 min-w-[140px] sm:w-auto">
                <Save className="h-4 w-4" />
                {isSubmitting ? "Saving..." : "Save Commitment"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ═══════════════════════════════════════════════════════
          PROCESS DIALOG
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={isProcessOpen} onOpenChange={open => { setIsProcessOpen(open); if (!open) resetProcess() }}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[900px] max-h-[95vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Process Commitment</DialogTitle>
            <DialogDescription>
              Processing {selectedIds.size} commitment{selectedIds.size !== 1 ? "s" : ""}. Fill PO details and SKU allocation.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5 py-1">

            {/* ── Selected Commitment Info ── */}
            {Array.from(selectedIds).map(id => {
              const c = pendingList.find(p => p.id === id)
              if (!c) return null
              const totalReqMt = skuRows.reduce((sum, r) => sum + (r.mt || 0), 0)
              const isOverLimit = totalReqMt > (c.remaining_qty ?? c.quantity) + 0.0001

              return (
                <div key={id} className={`rounded-lg border transition-all px-4 py-3 grid grid-cols-1 gap-3 text-sm sm:flex sm:flex-wrap sm:gap-6 ${isOverLimit ? "border-red-200 bg-red-50" : "border-blue-100 bg-blue-50/60"}`}>
                  <div>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Company Name</p>
                    <p className="font-semibold text-slate-800 mt-0.5">{c.party_name || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Oil Type</p>
                    <p className="font-semibold text-slate-800 mt-0.5">{c.oil_type || "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Total Qty</p>
                    <p className="font-semibold text-slate-800 mt-0.5">{c.quantity ?? "—"} {c.unit || ""}</p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Remaining Balance</p>
                    <p className={`font-semibold mt-0.5 ${isOverLimit ? "text-red-600" : "text-emerald-700"}`}>
                      {Number(c.remaining_qty ?? c.quantity).toFixed(4)} MT
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Requested Total</p>
                    <p className={`font-bold mt-0.5 ${isOverLimit ? "text-red-700" : "text-blue-700"}`}>
                      {totalReqMt.toFixed(4)} MT
                    </p>
                  </div>
                </div>
              )
            })}

            {/* ── Over the pending balance → admin approval ── */}
            {isProcessExcess && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm">
                <p className="font-semibold text-amber-800">
                  Requested qty is {processExcessMt.toFixed(4)} MT more than the commitment pending.
                </p>
                <p className="mt-1 text-amber-800">
                  This will be sent to admin for approval. The order will be created and move to the next stage only after it is approved. You can track it in the "Excess Approvals" tab.
                </p>
                <p className="mt-1 text-xs text-amber-700">
                  Allowed excess: up to {MAX_EXCESS_PCT}% of the commitment qty ({processMaxExcessMt.toFixed(4)} MT).
                </p>
                {selectedIds.size > 1 ? (
                  <p className="mt-2 font-semibold text-red-700">Select only one commitment to send an excess-quantity request.</p>
                ) : isProcessExcessOverCap ? (
                  <p className="mt-2 font-semibold text-red-700">
                    Excess of {processExcessMt.toFixed(4)} MT is more than the allowed {MAX_EXCESS_PCT}% ({processMaxExcessMt.toFixed(4)} MT). Reduce the SKU quantity.
                  </p>
                ) : (
                  <div className="mt-3">
                    <Label className="text-xs text-amber-900">Reason for extra quantity <span className="text-red-500">*</span></Label>
                    <Textarea
                      value={excessReason}
                      onChange={e => setExcessReason(e.target.value)}
                      placeholder="Why is more than the commitment pending required? (required)"
                      className="mt-1 bg-white"
                      rows={2}
                    />
                  </div>
                )}
              </div>
            )}

            {/* ── Order Submission Details ── */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-b pb-4">
              {/* Order Type is Through (is_order_through) */}
              <div className="space-y-2">
                <Label htmlFor="p-orderTypeThrough">Order Type is Through <span className="text-red-500">*</span></Label>
                <Select value={processOrderTypeThrough} onValueChange={(val) => {
                  setProcessOrderTypeThrough(val)
                  setBrokerName("")
                  setSalespersonName("")
                }}>
                  <SelectTrigger id="p-orderTypeThrough"><SelectValue placeholder="Select order type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direct">Direct</SelectItem>
                    <SelectItem value="broker">Broker</SelectItem>
                    <SelectItem value="salesperson">Salesperson</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {/* Order Type: Regular / Pre-Approval */}
              <div className="space-y-2">
                <Label htmlFor="p-orderType">Order Type</Label>
                <Select value={processOrderType} onValueChange={setProcessOrderType}>
                  <SelectTrigger id="p-orderType"><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="regular">Regular</SelectItem>
                    <SelectItem value="pre-approval">Pre-Approval</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="p-transportType">Transport Type <span className="text-red-500">*</span></Label>
                <Select value={transportType} onValueChange={setTransportType}>
                  <SelectTrigger id="p-transportType"><SelectValue placeholder="Select transport type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FOR">FOR</SelectItem>
                    <SelectItem value="EX-Depot">EX-Depot</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Conditional Broker / Salesperson */}
              {processOrderTypeThrough === "broker" && (
                <div className="space-y-2 col-span-full">
                  <Label>Broker Name <span className="text-red-500">*</span></Label>
                  <AsyncCombobox fetchOptions={fetchBrokerOptions} value={brokerName} onValueChange={setBrokerName} placeholder="Select broker" searchPlaceholder="Search broker..." />
                </div>
              )}
              {processOrderTypeThrough === "salesperson" && (
                <div className="space-y-2 col-span-full">
                  <Label>Salesperson <span className="text-red-500">*</span></Label>
                  <AsyncCombobox fetchOptions={fetchSalespersonOptions} value={salespersonName} onValueChange={setSalespersonName} placeholder="Select salesperson" searchPlaceholder="Search salesperson..." />
                </div>
              )}

              {/* Delivery Purpose & Depot */}
              <div className="space-y-2">
                <Label>Delivery Purpose</Label>
                <Select value={processDeliveryPurpose} onValueChange={setProcessDeliveryPurpose}>
                  <SelectTrigger><SelectValue placeholder="Select purpose" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="week-on-week">Week On Week</SelectItem>
                    <SelectItem value="future-period">Future Period</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {processDeliveryPurpose === "future-period" && (
                <div className="space-y-2">
                  <Label>Future Period Date</Label>
                  <Popover open={isFuturePeriodDatePickerOpen} onOpenChange={setIsFuturePeriodDatePickerOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        className={cn(
                          "w-full justify-start text-left font-normal",
                          !processFuturePeriodDate && "text-muted-foreground"
                        )}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {processFuturePeriodDate
                          ? format(new Date(processFuturePeriodDate), "PPP")
                          : <span>Pick a date</span>}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={processFuturePeriodDate ? new Date(processFuturePeriodDate) : undefined}
                        onSelect={(date) => {
                          if (date) {
                            setProcessFuturePeriodDate(format(date, "yyyy-MM-dd"))
                            setIsFuturePeriodDatePickerOpen(false)
                          }
                        }}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                  <p className="text-[10px] text-blue-600 font-medium">ℹ️ Date for future delivery scheduling</p>
                </div>
              )}
              <div className="space-y-2">
                <Label>Depo Name</Label>
                <AsyncCombobox fetchOptions={fetchDepoOptions} value={processDepoName} onValueChange={setProcessDepoName} placeholder="Select Depo" searchPlaceholder="Search depots..." />
              </div>

              {/* Start Date / End Date */}
              <div className="space-y-2">
                <Label htmlFor="p-startDate">Start Date</Label>
                <Input
                  id="p-startDate"
                  type="date"
                  value={processStartDate}
                  onChange={e => {
                    const val = e.target.value
                    setProcessStartDate(val)
                    setProcessDeliveryDateError("")
                    if (val) {
                      const d = new Date(val)
                      d.setDate(d.getDate() + 7)
                      setProcessEndDate(d.toISOString().split("T")[0])
                    } else {
                      setProcessEndDate("")
                    }
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="p-endDate">End Date</Label>
                <Input
                  id="p-endDate"
                  type="date"
                  value={processEndDate}
                  readOnly
                  className="bg-muted cursor-not-allowed"
                />
              </div>

              {/* Actual Delivery Date - Calendar with in-range highlight */}
              <div className="space-y-2">
                <Label>Actual Delivery Date</Label>
                <Popover open={isActualDeliveryPickerOpen} onOpenChange={setIsActualDeliveryPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !processActualDeliveryDate && "text-muted-foreground",
                        processDeliveryDateError && "border-red-500"
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {processActualDeliveryDate
                        ? format(new Date(processActualDeliveryDate), "PPP")
                        : <span>Pick a date</span>}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      selected={processActualDeliveryDate ? new Date(processActualDeliveryDate) : undefined}
                      onSelect={(date) => {
                        if (date) {
                          const val = format(date, "yyyy-MM-dd")
                          setProcessActualDeliveryDate(val)
                          setIsActualDeliveryPickerOpen(false)
                          // Validate within start-end range
                          if (processStartDate && processEndDate) {
                            const d = new Date(val)
                            const start = new Date(processStartDate)
                            const end = new Date(processEndDate)
                            if (d < start || d > end) {
                              setProcessDeliveryDateError(`Date must be between ${processStartDate} and ${processEndDate}`)
                            } else {
                              setProcessDeliveryDateError("")
                            }
                          } else {
                            setProcessDeliveryDateError("")
                          }
                        }
                      }}
                      initialFocus
                      modifiers={{
                        inRange: (date) => {
                          if (!processStartDate || !processEndDate) return false
                          const start = new Date(processStartDate)
                          const end = new Date(processEndDate)
                          return date >= start && date <= end
                        }
                      }}
                      modifiersClassNames={{
                        inRange: "bg-blue-100 text-blue-900 hover:bg-blue-200"
                      }}
                    />
                  </PopoverContent>
                </Popover>
                {processDeliveryDateError && (
                  <p className="text-xs text-red-600 font-medium">{processDeliveryDateError}</p>
                )}
              </div>

              {/* Advance Payment & Payment Terms */}
              <div className="space-y-2">
                <Label>Advance Payment to Be Taken</Label>
                <Select value={processAdvancePaymentTaken} onValueChange={setProcessAdvancePaymentTaken}>
                  <SelectTrigger><SelectValue placeholder="Select YES/NO" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NO">NO</SelectItem>
                    <SelectItem value="YES">YES</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                {processAdvancePaymentTaken === "YES" ? (
                  <>
                    <Label>Advance Amount (₹)</Label>
                    <Input type="number" value={processAdvancePayment} onChange={e => setProcessAdvancePayment(e.target.value)} placeholder="0.00" />
                  </>
                ) : (
                  <div className="opacity-50 pointer-events-none">
                    <Label>Advance Amount (₹)</Label>
                    <Input disabled placeholder="0.00" />
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <Label>Payment Terms</Label>
                <Select value={processPaymentTerms} onValueChange={setProcessPaymentTerms}>
                  <SelectTrigger><SelectValue placeholder="Select terms" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="advance">Advance</SelectItem>
                    <SelectItem value="7days">7 Days After Delivery</SelectItem>
                    <SelectItem value="delivery">On Delivery</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Order Category</Label>
                <Select value={processOrderCategory} onValueChange={setProcessOrderCategory}>
                  <SelectTrigger><SelectValue placeholder="Select Category" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Sales">Sales</SelectItem>
                    <SelectItem value="Stock Transfer">Stock Transfer</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Upload SO Copy */}
              <div className="space-y-2">
                <FileUploadField
                  label="Upload SO Copy"
                  accept="image/*,.jpg,.jpeg,.png,.webp,.gif,.bmp,.heic,.heif,.pdf"
                  fileName={processUploadCopy?.name || ""}
                  helperText="Max file size: 20 MB"
                  buttonText="Select SO Copy"
                  onFilesSelected={(files) => setProcessUploadCopy(files[0] || null)}
                />
              </div>

              {/* Remarks */}
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="p-remarks">Remarks</Label>
                <Input id="p-remarks" placeholder="Enter any remarks..." value={processRemarks} onChange={e => setProcessRemarks(e.target.value)} />
              </div>
            </div>

            {/* ── PO Details ── */}
            <div className="space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500 border-b pb-1">PO Details</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="po_no">PO No. <span className="text-red-500">*</span></Label>
                  <Input
                    id="po_no"
                    value={processPoNo}
                    onChange={e => setProcessPoNo(e.target.value)}
                    placeholder="Enter PO number"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="po_date">PO Date <span className="text-red-500">*</span></Label>
                  <Input
                    id="po_date"
                    type="date"
                    value={processPoDate}
                    onChange={e => setProcessPoDate(e.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* ── SKU Rows ── */}
            <div className="space-y-3">
              <div className="flex flex-col gap-2 border-b pb-2 sm:flex-row sm:items-center sm:justify-between sm:pb-1">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">SKU Details</p>
                <Button type="button" variant="outline" size="sm" onClick={addSkuRow} className="w-full gap-1 h-8 text-xs sm:h-7 sm:w-auto">
                  <Plus className="h-3 w-3" /> Add Sku
                </Button>
              </div>

              <div className="hidden rounded-lg border overflow-hidden sm:block">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b">
                    <tr>
                      <th className="w-7 text-center py-2 px-1 font-medium text-slate-500 text-xs">#</th>
                      <th className="py-2 px-2 text-left font-medium text-slate-600 text-xs text-nowrap">SKU Name *</th>
                      <th className="py-2 px-2 text-left font-medium text-slate-600 text-xs w-[110px]">Qty (Box) *</th>
                      <th className="py-2 px-2 text-left font-medium text-slate-600 text-xs w-[120px]">Weight (MT)</th>
                      <th className="py-2 px-2 text-left font-medium text-slate-600 text-xs w-[150px]">Rate *</th>
                      <th className="w-8"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {skuRows.map((row, idx) => {
                      const packType = (() => {
                        if (!row.sku) return "";
                        const u = row.sku.toUpperCase();
                        if (u.includes("JAR")) return "JAR";
                        if (u.includes("PP") || u.includes("POUCH")) return "PP";
                        if (u.includes("TIN")) return "TIN";
                        if (u.includes("CAN")) return "CAN";
                        if (u.includes("PKT") || u.includes("PACKET")) return "PKT";
                        return "";
                      })();

                      return (
                        <tr key={row.id} className="border-b last:border-0">
                          <td className="text-center py-1.5 px-1 text-xs font-bold text-slate-400">{idx + 1}</td>
                          <td className="py-1 px-2">
                            <AsyncCombobox
                              fetchOptions={fetchSkuOptions}
                              value={row.sku}
                              onValueChange={v => updateSkuRow(row.id, "sku", v)}
                              placeholder="Select Good Life SKU"
                              searchPlaceholder="Search SKU..."
                              className="h-8 text-sm"
                            />
                          </td>
                          <td className="py-1 px-2">
                            <Input
                              type="number" min="0" step="0.0001"
                              value={row.qty}
                              onChange={e => updateSkuRow(row.id, "qty", e.target.value)}
                              placeholder="0.0000"
                              className="h-8 text-sm w-full"
                            />
                          </td>
                          <td className="py-1 px-2">
                            <div className="h-8 flex items-center px-2 bg-slate-50 border rounded text-xs font-mono text-slate-600">
                              {row.mt ? row.mt.toFixed(4) : "0.0000"}
                            </div>
                          </td>
                          <td className="py-1 px-2">
                            <div className="flex items-center gap-1.5">
                              <Input
                                type="number" min="0" step="0.01"
                                value={row.rate}
                                onChange={e => updateSkuRow(row.id, "rate", e.target.value)}
                                placeholder="0.00"
                                className="h-8 text-sm flex-1"
                              />
                              {packType && (
                                <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-1 py-0.5 rounded border border-blue-100 whitespace-nowrap">
                                  {packType}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-1 px-1 text-center">
                            <Button
                              type="button" variant="ghost" size="icon"
                              className="h-7 w-7 text-red-400 hover:text-red-600 hover:bg-red-50"
                              onClick={() => removeSkuRow(row.id)}
                              disabled={skuRows.length === 1}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="space-y-3 sm:hidden">
                {skuRows.map((row, idx) => {
                  const packType = (() => {
                    if (!row.sku) return "";
                    const u = row.sku.toUpperCase();
                    if (u.includes("JAR")) return "JAR";
                    if (u.includes("PP") || u.includes("POUCH")) return "PP";
                    if (u.includes("TIN")) return "TIN";
                    if (u.includes("CAN")) return "CAN";
                    if (u.includes("PKT") || u.includes("PACKET")) return "PKT";
                    return "";
                  })();

                  return (
                    <div key={row.id} className="rounded-lg border p-3 space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-500">SKU {idx + 1}</p>
                        <Button
                          type="button" variant="ghost" size="icon"
                          className="h-8 w-8 text-red-400 hover:text-red-600 hover:bg-red-50"
                          onClick={() => removeSkuRow(row.id)}
                          disabled={skuRows.length === 1}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="space-y-2">
                        <Label>SKU Name *</Label>
                        <AsyncCombobox
                          fetchOptions={fetchSkuOptions}
                          value={row.sku}
                          onValueChange={v => updateSkuRow(row.id, "sku", v)}
                          placeholder="Select Good Life SKU"
                          searchPlaceholder="Search SKU..."
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-3">
                        <div className="space-y-2">
                          <Label>Qty (Box) *</Label>
                          <Input
                            type="number" min="0" step="0.0001"
                            value={row.qty}
                            onChange={e => updateSkuRow(row.id, "qty", e.target.value)}
                            placeholder="0.0000"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label>Weight (MT)</Label>
                          <div className="h-10 flex items-center px-3 bg-slate-50 border rounded text-sm font-mono text-slate-600">
                            {row.mt ? row.mt.toFixed(4) : "0.0000"}
                          </div>
                        </div>
                        <div className="space-y-2">
                          <Label>Rate *</Label>
                          <div className="flex items-center gap-2">
                            <Input
                              type="number" min="0" step="0.01"
                              value={row.rate}
                              onChange={e => updateSkuRow(row.id, "rate", e.target.value)}
                              placeholder="0.00"
                              className="min-w-0 flex-1"
                            />
                            {packType && (
                              <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-1.5 py-1 rounded border border-blue-100 whitespace-nowrap">
                                {packType}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setIsProcessOpen(false)} disabled={isProcessing} className="w-full sm:w-auto">Cancel</Button>
            <Button
              onClick={handleProcessSubmit}
              disabled={isProcessing || (isProcessExcess && (selectedIds.size !== 1 || isProcessExcessOverCap || !excessReason.trim()))}
              className={`w-full gap-2 min-w-[130px] sm:w-auto ${isProcessExcess ? "bg-amber-600 hover:bg-amber-700" : "bg-emerald-600 hover:bg-emerald-700"}`}
            >
              <ChevronRight className="h-4 w-4" />
              {isProcessing ? (isProcessExcess ? "Sending..." : "Processing...") : (isProcessExcess ? "Send for Approval" : "Confirm Process")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══════════════════════════════════════════════════════
          PO RAISED DETAILS POPUP
      ═══════════════════════════════════════════════════════ */}
      <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[1250px] max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>PO Raised Details — {detailsRow?.commitment_no}</DialogTitle>
            <DialogDescription>
              Commitment: <span className="font-semibold">{detailsRow?.party_name}</span>
              {" | "}
              Oil Type: <span className="font-semibold">{detailsRow?.oil_type}</span>
              {" | "}
              Total Qty: <span className="font-semibold">{detailsRow?.quantity} {detailsRow?.unit}</span>
            </DialogDescription>
          </DialogHeader>

          {isLoadingDetails ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
              <RefreshCw className="h-5 w-5 animate-spin mr-2" /> Loading details...
            </div>
          ) : detailsData ? (
            <div className="space-y-4">
              {/* Summary row */}
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-4 py-3 text-sm sm:flex sm:flex-wrap sm:gap-6">
                <div>
                  <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Commitment No.</p>
                  <p className="font-mono font-semibold text-blue-700 mt-0.5">{detailsRow?.commitment_no}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Total PO Raised (MT)</p>
                  <p className="font-semibold text-slate-800 mt-0.5">{Number(detailsData.total_processed_mt).toFixed(4)} MT</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">No. of Times Raised</p>
                  <p className="font-semibold text-slate-800 mt-0.5">{detailsData.raise_count} time{detailsData.raise_count !== 1 ? "s" : ""}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 font-medium uppercase tracking-wider">Commitment Date</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {detailsRow?.commitment_date ? new Date(detailsRow.commitment_date).toLocaleDateString("en-IN") : "—"}
                  </p>
                </div>
              </div>

              {/* Details table */}
              {detailsData.details?.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">No PO raised yet for this commitment.</p>
              ) : (
                <>
                  <div className="hidden rounded-lg border overflow-x-auto sm:block">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b">
                        <tr>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">#</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Raised On</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">DO No.</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs text-nowrap">PO No.</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">PO Date</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">SKU</th>
                          <th className="py-2 px-3 text-right font-medium text-slate-600 text-xs">Qty (Box)</th>
                          <th className="py-2 px-3 text-right font-medium text-slate-600 text-xs">Weight (MT)</th>
                          <th className="py-2 px-3 text-right font-medium text-slate-600 text-xs">Rate</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Category</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Order Type</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Depo</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Payment Terms</th>
                          <th className="py-2 px-3 text-left font-medium text-slate-600 text-xs">Remarks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detailsData.details.map((d: any, idx: number) => (
                          <tr key={d.id} className="border-b last:border-0 hover:bg-slate-50">
                            <td className="py-2 px-3 text-xs font-bold text-slate-400">{idx + 1}</td>
                            <td className="py-2 px-3 text-xs">
                              {d.actual1 ? new Date(d.actual1).toLocaleDateString("en-IN") : "—"}
                            </td>
                            <td className="py-2 px-3 font-mono text-xs font-bold text-emerald-700">{d.order_no || "—"}</td>
                            <td className="py-2 px-3 font-mono text-xs font-semibold text-blue-700">{d.po_no || "—"}</td>
                            <td className="py-2 px-3 text-xs">
                              {d.po_date ? new Date(d.po_date).toLocaleDateString("en-IN") : "—"}
                            </td>
                            <td className="py-2 px-3 text-xs max-w-[160px] truncate" title={d.sku}>{d.sku || "—"}</td>
                            <td className="py-2 px-3 text-right font-mono text-xs">{d.sku_quantity ?? "—"}</td>
                            <td className="py-2 px-3 text-right font-mono text-xs font-semibold text-emerald-700">
                              {d.sku_weight_mt ? Number(d.sku_weight_mt).toFixed(4) : "—"}
                            </td>
                            <td className="py-2 px-3 text-right font-mono text-xs">
                              {d.sku_rate ? `₹${d.sku_rate}` : "—"}
                            </td>
                            <td className="py-2 px-3 text-xs">
                              <Badge variant="outline" className={cn(
                                "text-[10px] px-1.5 py-0 h-4 uppercase font-bold border",
                                d.order_category === "Stock Transfer" ? "border-purple-200 bg-purple-50 text-purple-700" : "border-blue-200 bg-blue-50 text-blue-700"
                              )}>
                                {d.order_category || "Sales"}
                              </Badge>
                            </td>
                            <td className="py-2 px-3 text-xs">{d.order_type || "—"}</td>
                            <td className="py-2 px-3 text-xs">{d.depo_name || "—"}</td>
                            <td className="py-2 px-3 text-xs">{d.payment_terms || "—"}</td>
                            <td className="py-2 px-3 text-xs max-w-[140px] truncate" title={d.remarks}>{d.remarks || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 border-t">
                        <tr>
                          <td colSpan={7} className="py-2 px-3 text-xs font-semibold text-slate-600 text-right">Total Weight:</td>
                          <td className="py-2 px-3 text-right font-mono text-xs font-bold text-emerald-700">
                            {Number(detailsData.total_processed_mt).toFixed(4)} MT
                          </td>
                          <td colSpan={5} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <div className="space-y-3 sm:hidden">
                  {detailsData.details.map((d: any, idx: number) => (
                    <div key={d.id} className="rounded-lg border p-3 space-y-3 bg-white">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">DO No.</p>
                          <p className="font-mono text-sm font-bold text-emerald-700 break-words">{d.order_no || "—"}</p>
                        </div>
                        <Badge variant="outline" className={cn(
                          "text-[10px] px-1.5 py-0 uppercase font-bold border shrink-0",
                          d.order_category === "Stock Transfer" ? "border-purple-200 bg-purple-50 text-purple-700" : "border-blue-200 bg-blue-50 text-blue-700"
                        )}>
                          {d.order_category || "Sales"}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Raised On</p>
                          <p>{d.actual1 ? new Date(d.actual1).toLocaleDateString("en-IN") : "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">PO No.</p>
                          <p className="font-mono font-semibold text-blue-700 break-words">{d.po_no || "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">PO Date</p>
                          <p>{d.po_date ? new Date(d.po_date).toLocaleDateString("en-IN") : "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Weight (MT)</p>
                          <p className="font-mono font-semibold text-emerald-700">{d.sku_weight_mt ? Number(d.sku_weight_mt).toFixed(4) : "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Qty (Box)</p>
                          <p className="font-mono">{d.sku_quantity ?? "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Rate</p>
                          <p className="font-mono">{d.sku_rate ? `₹${d.sku_rate}` : "—"}</p>
                        </div>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">SKU</p>
                        <p className="text-xs font-medium break-words">{d.sku || "—"}</p>
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Order Type</p>
                          <p>{d.order_type || "—"}</p>
                        </div>
                        <div>
                          <p className="text-[10px] font-bold uppercase text-slate-400">Depo</p>
                          <p>{d.depo_name || "—"}</p>
                        </div>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Payment Terms</p>
                        <p className="text-xs">{d.payment_terms || "—"}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Remarks</p>
                        <p className="text-xs break-words">{d.remarks || "—"}</p>
                      </div>
                    </div>
                  ))}
                  <div className="rounded-lg border bg-slate-50 p-3 text-right">
                    <p className="text-xs font-semibold text-slate-600">Total Weight</p>
                    <p className="font-mono text-sm font-bold text-emerald-700">{Number(detailsData.total_processed_mt).toFixed(4)} MT</p>
                  </div>
                  </div>
                </>
              )}
            </div>
          ) : (
            <p className="text-center text-muted-foreground py-8">No data available.</p>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setIsDetailsOpen(false)} className="w-full sm:w-auto">Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  )
}
