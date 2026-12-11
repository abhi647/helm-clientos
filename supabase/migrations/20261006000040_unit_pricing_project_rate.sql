-- Correct production installs that received unit pricing before the project-level rate-unit distinction was clarified.
do $$
declare v_definition text;
begin
  select pg_get_functiondef('public.setup_unit_pricing(uuid,text,text,text,jsonb)'::regprocedure) into v_definition;
  v_definition := replace(v_definition,
    'update public.projects set billing_model = ''fixed_price'', rate_unit = ''unit'' where id = p_project',
    'update public.projects set billing_model = ''fixed_price'', rate_unit = ''day'' where id = p_project');
  execute v_definition;
end $$;
