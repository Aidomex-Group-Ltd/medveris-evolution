import { useState } from "react";
import { Card, DataList, ErrorState, Field, Input, LoadingState, Notice, Table } from "@medveris/ui";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useQuery } from "../../lib/useQuery";
import { paymentMethodLabel } from "./PosReceipt";

interface Report {
  summary: Array<{ day: string; sales: number; revenue: number; tax: number; discount: number }>;
  totals: { sales: number; grossSales: number; discounts: number; tax: number; netSales: number; returns: number; netAfterReturns: number };
  byOperator: Array<{ cashierId: string; name: string; sales: number; revenue: number }>;
  byLocation: Array<{ locationId: string; name: string; sales: number; revenue: number }>;
  byPaymentMethod: Array<{ paymentMethod: string; sales: number; revenue: number }>;
  byCategory: Array<{ category: string; quantity: number; revenue: number }>;
  items: Array<{ itemCode: string; name: string; quantity: number; revenue: number; cost: number | null; margin: number | null }>;
  returns: Array<{ returnNumber: string; saleNumber: string; reason: string; refundMethod: string; refundAmount: number; createdAt: string; createdByName: string }>;
  movement: Array<{ itemCode: string; name: string; issued: number; restocked: number }>;
  ownSalesOnly: boolean;
}

export function PosReports() {
  const [from, setFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const suffix = params.toString();
  const report = useQuery<Report>(`/pharmacy/reports/sales${suffix ? `?${suffix}` : ""}`);
  const data = report.data;
  const money = (value: number | null) => value === null ? "—" : formatMoney(value, "UGX");

  return (
    <div className="mv-stack">
      <Card title="Sales report" description={data?.ownSalesOnly ? "Your own sales in this period." : "Completed sales in this period. Voided sales are excluded; returns are shown separately."}>
        <div className="mv-form-grid">
          <Field label="From" htmlFor="report-from"><Input id="report-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></Field>
          <Field label="To" htmlFor="report-to"><Input id="report-to" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></Field>
        </div>
        {report.loading && !data ? <LoadingState /> : report.error ? <ErrorState message={report.error} onRetry={report.reload} /> : data ? (
          <DataList items={[
            { label: "Sales", value: data.totals.sales },
            { label: "Gross sales", value: money(data.totals.grossSales) },
            { label: "Discounts", value: money(data.totals.discounts) },
            { label: "Tax", value: money(data.totals.tax) },
            { label: "Net sales", value: money(data.totals.netSales) },
            { label: "Returns refunded", value: money(data.totals.returns) },
            { label: "Net after returns", value: <strong>{money(data.totals.netAfterReturns)}</strong> },
          ]} />
        ) : null}
      </Card>
      {data ? (
        <>
          <div className="mv-grid-2">
            <Card title="Daily sales">
              <Table head={["Day", "Sales", "Revenue", "Discount"]} caption="Daily sales">
                {data.summary.map((row) => <tr key={row.day}><td>{row.day}</td><td>{row.sales}</td><td>{money(row.revenue)}</td><td>{money(row.discount)}</td></tr>)}
              </Table>
            </Card>
            <Card title="Payment methods">
              <Table head={["Method", "Sales", "Amount"]} caption="Payment method breakdown">
                {data.byPaymentMethod.map((row) => <tr key={row.paymentMethod}><td>{paymentMethodLabel(row.paymentMethod)}</td><td>{row.sales}</td><td>{money(row.revenue)}</td></tr>)}
              </Table>
            </Card>
            <Card title="By operator">
              <Table head={["Operator", "Sales", "Amount"]} caption="Sales by operator">
                {data.byOperator.map((row) => <tr key={row.cashierId}><td>{row.name}</td><td>{row.sales}</td><td>{money(row.revenue)}</td></tr>)}
              </Table>
            </Card>
            <Card title="By counter">
              <Table head={["Counter", "Sales", "Amount"]} caption="Sales by counter">
                {data.byLocation.map((row) => <tr key={row.locationId}><td>{row.name}</td><td>{row.sales}</td><td>{money(row.revenue)}</td></tr>)}
              </Table>
            </Card>
            <Card title="By category">
              <Table head={["Category", "Units", "Amount"]} caption="Sales by category">
                {data.byCategory.map((row) => <tr key={row.category}><td>{row.category}</td><td>{row.quantity}</td><td>{money(row.revenue)}</td></tr>)}
              </Table>
            </Card>
            <Card title="Stock movement from sales">
              <Table head={["Product", "Issued", "Returned to stock"]} caption="Inventory movement">
                {data.movement.map((row) => <tr key={row.itemCode}><td>{row.name}</td><td>{row.issued}</td><td>{row.restocked}</td></tr>)}
              </Table>
            </Card>
          </div>
          <Card title="By product" description="Margin is shown only where every batch sold carries a purchase cost; otherwise it would not be reliable.">
            <Table head={["Product", "Units sold", "Amount", "Cost", "Margin"]} caption="Sales by product">
              {data.items.map((row) => (
                <tr key={row.itemCode}><td><strong>{row.name}</strong> <span className="mv-small mv-muted mv-id">{row.itemCode}</span></td><td>{row.quantity}</td><td>{money(row.revenue)}</td><td>{money(row.cost)}</td><td>{money(row.margin)}</td></tr>
              ))}
            </Table>
            <div className="mv-row">
              <a className="mv-button mv-button--secondary mv-button--sm" href={`/api/v1/pharmacy/reports/sales?format=csv${suffix ? `&${suffix}` : ""}`}>Download CSV</a>
            </div>
          </Card>
          <Card title="Returns">
            {!data.returns.length ? <Notice tone="info">No returns in this period.</Notice> : (
              <Table head={["Return", "Sale", "Reason", "Refund", "By", "When"]} caption="Returns">
                {data.returns.map((row) => (
                  <tr key={row.returnNumber}><td className="mv-id">{row.returnNumber}</td><td className="mv-id">{row.saleNumber}</td><td>{row.reason}</td>
                    <td>{money(row.refundAmount)} <span className="mv-small mv-muted">{paymentMethodLabel(row.refundMethod)}</span></td><td>{row.createdByName}</td><td className="mv-small">{formatDateTime(row.createdAt)}</td></tr>
                ))}
              </Table>
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}
