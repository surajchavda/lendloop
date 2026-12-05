"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type FormEvent } from "react";
import { Badge, Button, Card, ConfirmButton, EmptyState, ErrorText, Field, INPUT_CLASS, Loading, PageHeader, SectionTitle } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { CATEGORIES, CATEGORY_LABELS, CONDITIONS, CONDITION_LABELS, LIMITS, type Category, type Condition } from "@/convex/lib/constants";
import { formatDay } from "@/lib/format";
import { useAction } from "@/lib/hooks";

type MyTool = FunctionReturnType<typeof api.tools.mine>[number];

export default function ListingsPage() {
  const tools = useQuery(api.tools.mine, {});
  const [editingId, setEditingId] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="My listings" description="Tools you are willing to lend to neighbours." />

      <Card>
        <h2 className="mb-3 font-medium">List a tool</h2>
        <ToolForm />
      </Card>

      <SectionTitle count={tools?.length}>Your tools</SectionTitle>
      {tools === undefined ? (
        <Loading label="Loading your listings" />
      ) : tools.length === 0 ? (
        <EmptyState title="You have not listed anything yet" hint="Add your first tool with the form above." />
      ) : (
        <ul className="space-y-3">
          {tools.map((tool) => (
            <li key={tool._id}>
              {editingId === tool._id ? (
                <Card>
                  <ToolForm tool={tool} onDone={() => setEditingId(null)} />
                </Card>
              ) : (
                <ListingCard tool={tool} onEdit={() => setEditingId(tool._id)} />
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ListingCard({ tool, onEdit }: { tool: MyTool; onEdit: () => void }) {
  const remove = useAction(useMutation(api.tools.remove));
  const { availability } = tool;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="font-medium">{tool.name}</h3>
          <p className="mt-0.5 text-sm text-stone-500">
            {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}
          </p>
        </div>
        {availability.state === "available" ? (
          <Badge tone="green">Available</Badge>
        ) : availability.state === "on_loan" ? (
          <Badge tone="amber">On loan until {formatDay(availability.until)}</Badge>
        ) : (
          <Badge tone="red">Overdue since {formatDay(availability.since)}</Badge>
        )}
      </div>
      {tool.description && <p className="mt-2 text-sm text-stone-700">{tool.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onEdit}>
          Edit
        </Button>
        <ConfirmButton
          label="Delete"
          confirmLabel="Confirm delete"
          disabled={remove.pending}
          onConfirm={() => remove.run({ toolId: tool._id })}
        />
      </div>
      <div className="mt-2">
        <ErrorText message={remove.error} />
      </div>
    </Card>
  );
}

/** Creates a listing, or edits `tool` when one is given. */
function ToolForm({ tool, onDone }: { tool?: MyTool; onDone?: () => void }) {
  const [name, setName] = useState(tool?.name ?? "");
  const [category, setCategory] = useState<Category>(tool?.category ?? "power_tools");
  const [condition, setCondition] = useState<Condition>(tool?.condition ?? "good");
  const [description, setDescription] = useState(tool?.description ?? "");
  const create = useAction(useMutation(api.tools.create));
  const update = useAction(useMutation(api.tools.update));
  const action = tool ? update : create;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const fields = { name, category, condition, description };
    if (tool) {
      if (await update.run({ toolId: tool._id, ...fields })) onDone?.();
    } else if (await create.run(fields)) {
      setName("");
      setDescription("");
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field label="Name">
          <input
            required
            minLength={LIMITS.toolNameMin}
            maxLength={LIMITS.toolNameMax}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Cordless drill"
            className={INPUT_CLASS}
          />
        </Field>
      </div>
      <Field label="Category">
        <select value={category} onChange={(e) => setCategory(e.target.value as Category)} className={INPUT_CLASS}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Condition">
        <select value={condition} onChange={(e) => setCondition(e.target.value as Condition)} className={INPUT_CLASS}>
          {CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {CONDITION_LABELS[c]}
            </option>
          ))}
        </select>
      </Field>
      <div className="sm:col-span-2">
        <Field label="Short description" hint={`${description.length}/${LIMITS.descriptionMax}`}>
          <textarea
            rows={2}
            maxLength={LIMITS.descriptionMax}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="18V, comes with two batteries and a bit set."
            className={`${INPUT_CLASS} py-2`}
          />
        </Field>
      </div>
      <div className="space-y-2 sm:col-span-2">
        <ErrorText message={action.error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={action.pending}>
            {action.pending ? "Saving…" : tool ? "Save changes" : "List tool"}
          </Button>
          {tool && (
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
