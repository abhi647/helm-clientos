-- Fixed-price work can be priced per delivered unit (for example two report types at different rates), not only milestones.
create or replace function public.setup_unit_pricing(p_project uuid, p_currency text, p_po text default null,
  p_notes text default '', p_units jsonb default '[]') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_project public.projects; v_card public.rate_cards; v_id uuid; r jsonb; v_pos int := 0;
begin
  select * into v_project from public.projects where id = p_project;
  if v_project.id is null or not private.can_price(v_project.customer_id) then raise exception 'not allowed'; end if;
  if p_currency !~ '^[A-Z]{3}$' then raise exception 'choose a currency'; end if;
  if jsonb_array_length(coalesce(p_units, '[]')) = 0 then raise exception 'add at least one unit price'; end if;

  select * into v_card from public.rate_cards where project_id = p_project and status in ('draft', 'pending', 'changes_requested');
  if v_card.status = 'pending' then raise exception 'the customer is reviewing the rates; recall the pricing before changing it'; end if;
  if v_card.id is null then
    insert into public.rate_cards (project_id, customer_id, version, currency, po_number, notes)
    values (p_project, v_project.customer_id, coalesce((select max(version) from public.rate_cards where project_id = p_project), 0) + 1,
            p_currency, nullif(trim(p_po), ''), coalesce(p_notes, '')) returning id into v_id;
  else
    v_id := v_card.id;
    update public.phases set rate_line_id = null where rate_line_id in (select id from public.rate_card_lines where rate_card_id = v_id);
    update public.tasks set rate_line_id = null where rate_line_id in (select id from public.rate_card_lines where rate_card_id = v_id);
    delete from public.rate_card_lines where rate_card_id = v_id;
    update public.rate_cards set currency = p_currency, po_number = nullif(trim(p_po), ''), notes = coalesce(p_notes, ''), monthly_cap = null where id = v_id;
  end if;
  -- Project rate_unit is the time-rate default (hour/day/month); each price line carries its actual unit, e.g. report.
  update public.projects set billing_model = 'fixed_price', rate_unit = 'day' where id = p_project;

  for r in select * from jsonb_array_elements(p_units) loop
    if coalesce(trim(r->>'label'), '') = '' or coalesce(trim(r->>'unit'), '') = '' or coalesce((r->>'rate')::numeric, -1) < 0 then
      raise exception 'each unit price needs a label, unit and non-negative rate';
    end if;
    insert into public.rate_card_lines (rate_card_id, customer_id, kind, label, unit, rate, planned_quantity, position)
    values (v_id, v_project.customer_id, 'unit', trim(r->>'label'), trim(r->>'unit'), (r->>'rate')::numeric,
            nullif(r->>'planned_quantity', '')::numeric, v_pos);
    v_pos := v_pos + 1;
  end loop;
  return v_id;
end $$;

revoke execute on function public.setup_unit_pricing(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.setup_unit_pricing(uuid, text, text, text, jsonb) to authenticated;
