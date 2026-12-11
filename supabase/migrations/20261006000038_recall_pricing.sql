-- A pricing draft can be recalled from customer review before its model or rates are changed through Helm or MCP.
create or replace function public.recall_rate_card(p_card uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.rate_cards;
begin
  select * into v from public.rate_cards where id = p_card for update;
  if v.id is null or not (private.is_staff_of(v.customer_id) and private.staff_role() in ('admin', 'ceo')) then
    raise exception 'not allowed';
  end if;
  if v.status <> 'pending' then raise exception 'only pricing currently with the customer can be recalled'; end if;
  update public.rate_cards set status = 'changes_requested', decision_note = 'Recalled by Seven Billion for changes',
    decided_at = now(), decided_by = (select auth.uid()) where id = p_card;
  perform private.log(v.customer_id, v.project_id, 'recalled the rate card for changes', 'rate_card', p_card, 'shared');
end $$;

revoke execute on function public.recall_rate_card(uuid) from public, anon;
grant execute on function public.recall_rate_card(uuid) to authenticated;
