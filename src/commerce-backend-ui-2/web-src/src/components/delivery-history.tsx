import { useState, type FormEvent } from "react";
import { useHostConnection, useIms } from "@adobe/aio-commerce-lib-admin-ui/web";
import {
  Button, Cell, Column, Content, Form, Heading, InlineAlert, ProgressCircle, Row,
  StatusLight, TableBody, TableHeader, TableView, TextField,
} from "@react-spectrum/s2";
import { fetchHistory, HistoryRequestError, type HistoryItem } from "#web/api/history.ts";

const CUSTOMER_ID = /^[1-9]\d{0,9}$/;

const ERROR_TEXT: Record<string, string> = {
  forbidden: "You do not have permission to view welcome-delivery history.",
  history_unavailable: "Delivery history is temporarily unavailable. Please try again.",
  invalid_customer_id: "Enter a valid customer ID (a positive whole number).",
  app_misconfigured: "The app is not configured correctly. Contact your administrator.",
};

const STATUS_VARIANT = { delivered: "positive", failed: "negative", received: "notice" } as const;

type View =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; customerId: string; items: HistoryItem[]; nextCursor: string | null; loadingMore: boolean };

const formatTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

/** Read-only welcome-delivery history for one customer, newest attempts first. */
export function DeliveryHistory() {
  const ims = useIms();
  const host = useHostConnection();
  const [customerId, setCustomerId] = useState("");
  const [view, setView] = useState<View>({ kind: "idle" });

  if (ims.error) {
    return <InlineAlert variant="negative"><Content>Open this page from the Commerce Admin.</Content></InlineAlert>;
  }

  const describe = (error: unknown) =>
    ERROR_TEXT[error instanceof HistoryRequestError ? error.code : ""] ?? "Could not load delivery history.";

  const load = async (event?: FormEvent) => {
    event?.preventDefault();
    const id = customerId.trim();
    if (!CUSTOMER_ID.test(id)) {
      setView({ kind: "error", message: ERROR_TEXT.invalid_customer_id! });
      return;
    }
    setView({ kind: "loading" });
    try {
      const page = await fetchHistory(ims.data, id);
      setView({ kind: "loaded", customerId: id, items: page.items, nextCursor: page.next_cursor, loadingMore: false });
    } catch (error) {
      setView({ kind: "error", message: describe(error) });
    }
  };

  const loadMore = async () => {
    if (view.kind !== "loaded" || !view.nextCursor) return;
    setView({ ...view, loadingMore: true });
    try {
      const page = await fetchHistory(ims.data, view.customerId, view.nextCursor);
      setView({ ...view, items: [...view.items, ...page.items], nextCursor: page.next_cursor, loadingMore: false });
    } catch (error) {
      setView({ kind: "error", message: describe(error) });
    }
  };

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 16, padding: 24 }}>
      <Heading level={1}>Welcome Delivery History</Heading>
      <Form onSubmit={load}>
        <TextField
          label="Customer ID"
          description="The customer's entity ID from Customers > All Customers."
          inputMode="numeric"
          value={customerId}
          onChange={setCustomerId}
          isRequired
        />
        <div style={{ display: "flex", gap: 8 }}>
          <Button type="submit" variant="accent" isPending={view.kind === "loading"}>Show history</Button>
          {host.error === null && <Button variant="secondary" onPress={() => void host.actions.close()}>Close</Button>}
        </div>
      </Form>

      {view.kind === "loading" && <ProgressCircle aria-label="Loading history" isIndeterminate />}

      {view.kind === "error" && (
        <InlineAlert variant="negative"><Heading>Error</Heading><Content>{view.message}</Content></InlineAlert>
      )}

      {view.kind === "loaded" && view.items.length === 0 && (
        <InlineAlert variant="informative">
          <Heading>No attempts yet</Heading>
          <Content>No welcome notification has been attempted for customer {view.customerId}.</Content>
        </InlineAlert>
      )}

      {view.kind === "loaded" && view.items.length > 0 && (
        <>
          <TableView aria-label={`Welcome delivery attempts for customer ${view.customerId}`}>
            <TableHeader>
              <Column isRowHeader>Event time</Column>
              <Column>Status</Column>
              <Column>Capture ID</Column>
              <Column>Completed</Column>
              <Column>Error</Column>
            </TableHeader>
            <TableBody items={view.items}>
              {(item) => (
                <Row id={item.attempt_id}>
                  <Cell>{formatTime(item.event_time)}</Cell>
                  <Cell><StatusLight variant={STATUS_VARIANT[item.status] ?? "neutral"}>{item.status}</StatusLight></Cell>
                  <Cell>{item.capture_id ?? "—"}</Cell>
                  <Cell>{formatTime(item.completed_at)}</Cell>
                  <Cell>{item.error_category ?? "—"}</Cell>
                </Row>
              )}
            </TableBody>
          </TableView>
          {view.nextCursor && (
            <Button variant="secondary" onPress={() => void loadMore()} isPending={view.loadingMore}>Load older attempts</Button>
          )}
        </>
      )}
    </section>
  );
}
