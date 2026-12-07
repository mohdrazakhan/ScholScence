-- Apply after security_lockdown.sql. Restrictive policies narrow the existing
-- tenant policies without changing who can read classes and sections.
begin;

do $$
declare
  target_table text;
  operation text;
  scope text := '(public.is_platform_admin() or (school_id = public.current_school_id() and public.current_app_role() in (''SCHOOL_ADMIN'', ''PRINCIPAL'')))';
  new_scope text;
begin
  foreach target_table in array array['classes', 'sections'] loop
    new_scope := scope;
    if target_table = 'sections' then
      new_scope := new_scope || '
        and exists (select 1 from public.classes c where c.id = sections.class_id and c.school_id = sections.school_id)
        and exists (select 1 from public.academic_years y where y.id = sections.academic_year_id and y.school_id = sections.school_id)';
    end if;

    foreach operation in array array['insert', 'update', 'delete'] loop
      execute format('drop policy if exists %I on public.%I', 'grade_admin_' || operation, target_table);
      execute format(
        'create policy %I on public.%I as restrictive for %s to anon, authenticated %s %s',
        'grade_admin_' || operation, target_table, operation,
        case when operation <> 'insert' then 'using (' || scope || ')' else '' end,
        case when operation <> 'delete' then 'with check (' || new_scope || ')' else '' end
      );
    end loop;
  end loop;
end $$;

commit;
