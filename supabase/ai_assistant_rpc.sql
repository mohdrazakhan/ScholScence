-- ==============================================================================
-- Migration: AI Assistant Copilot RPCs (Strict RBAC & Full Task Automation)
-- Purpose: Powers the autonomous Sense AI Assistant for SchoolSense.
--          Enables natural-language queries and direct execution of tasks matching
--          the logged-in user's role:
--          - Admissions: ai_action_enroll_student (Admin only)
--          - Attendance: ai_action_mark_attendance (Faculty & Admin)
--          - Homework:   ai_action_post_homework (Faculty & Admin)
--          - Notices:    ai_action_publish_notice (Faculty & Admin)
--          - Fees:       ai_action_collect_fee (Fee Manager & Admin)
--          - Queries:    ai_query_school_data, ai_search_students, ai_get_school_context
-- Security: Derives school_id and caller role strictly from current_session()
--           and current_app_role(). Defends against privilege escalation.
-- ==============================================================================

SET search_path = public, extensions;

-- 1. Helper RPC: ai_get_school_context
CREATE OR REPLACE FUNCTION public.ai_get_school_context()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_role TEXT;
  v_user_id UUID;
  v_acad_year RECORD;
  v_classes JSONB;
  v_school_name TEXT;
  v_allowed_capabilities JSONB;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required';
  END IF;

  v_school_id := (v_sess ->> 'school_id')::UUID;
  v_user_id   := (v_sess ->> 'user_id')::UUID;
  v_role      := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', 'STAFF'));

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'School context missing from active session';
  END IF;

  -- 1. Fetch School Name
  SELECT name INTO v_school_name
    FROM public.schools
   WHERE id = v_school_id;

  -- 2. Resolve current or latest academic year
  SELECT id, name, start_date, end_date
    INTO v_acad_year
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  -- 3. Aggregate active classes with their nested sections
  SELECT COALESCE(jsonb_agg(c_data ORDER BY (c_data->>'display_order')::INT, c_data->>'name'), '[]'::JSONB)
    INTO v_classes
    FROM (
      SELECT jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'code', c.code,
        'display_order', c.display_order,
        'sections', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', s.id,
            'name', s.name,
            'code', s.code,
            'capacity', s.capacity
          ) ORDER BY s.name)
          FROM public.sections s
          WHERE s.class_id = c.id
            AND s.school_id = v_school_id
            AND (s.status = 'ACTIVE' OR s.status IS NULL)
            AND (v_acad_year.id IS NULL OR s.academic_year_id = v_acad_year.id)
        ), '[]'::JSONB)
      ) AS c_data
      FROM public.classes c
      WHERE c.school_id = v_school_id
        AND c.status = 'ACTIVE'
    ) sub;

  -- 4. Map permitted capabilities based on exact role
  IF v_role IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL') THEN
    v_allowed_capabilities := jsonb_build_object(
      'canEnrollStudents', true,
      'canMarkAttendance', true,
      'canPostHomework', true,
      'canPublishNotice', true,
      'canCollectFees', true,
      'canSearchAllStudents', true,
      'canQueryFees', true,
      'canQueryAttendance', true,
      'canQueryOverview', true,
      'canQueryNotices', true,
      'canQueryComplaints', true,
      'scopeDescription', 'Full Campus Administration'
    );
  ELSIF v_role = 'FEE_MANAGER' THEN
    v_allowed_capabilities := jsonb_build_object(
      'canEnrollStudents', false,
      'canMarkAttendance', false,
      'canPostHomework', false,
      'canPublishNotice', false,
      'canCollectFees', true,
      'canSearchAllStudents', true,
      'canQueryFees', true,
      'canQueryAttendance', false,
      'canQueryOverview', true,
      'canQueryNotices', true,
      'canQueryComplaints', false,
      'scopeDescription', 'Fee & Invoicing Management Only'
    );
  ELSIF v_role IN ('TEACHER', 'CLASS_TEACHER', 'STAFF') THEN
    v_allowed_capabilities := jsonb_build_object(
      'canEnrollStudents', false,
      'canMarkAttendance', true,
      'canPostHomework', true,
      'canPublishNotice', true,
      'canCollectFees', false,
      'canSearchAllStudents', true,
      'canQueryFees', false,
      'canQueryAttendance', true,
      'canQueryOverview', true,
      'canQueryNotices', true,
      'canQueryComplaints', true,
      'scopeDescription', 'Academic & Attendance Faculty'
    );
  ELSIF v_role IN ('GUARDIAN', 'PARENT') THEN
    v_allowed_capabilities := jsonb_build_object(
      'canEnrollStudents', false,
      'canMarkAttendance', false,
      'canPostHomework', false,
      'canPublishNotice', false,
      'canCollectFees', false,
      'canSearchAllStudents', false,
      'canQueryFees', true,
      'canQueryAttendance', true,
      'canQueryOverview', false,
      'canQueryNotices', true,
      'canQueryComplaints', true,
      'scopeDescription', 'Parent / Guardian Portal (Own Children Only)'
    );
  ELSE
    v_allowed_capabilities := jsonb_build_object(
      'canEnrollStudents', false,
      'canMarkAttendance', false,
      'canPostHomework', false,
      'canPublishNotice', false,
      'canCollectFees', false,
      'canSearchAllStudents', false,
      'canQueryFees', false,
      'canQueryAttendance', false,
      'canQueryOverview', false,
      'canQueryNotices', true,
      'canQueryComplaints', false,
      'scopeDescription', 'Limited View'
    );
  END IF;

  RETURN jsonb_build_object(
    'school_id', v_school_id,
    'school_name', v_school_name,
    'user_id', v_user_id,
    'role', v_role,
    'capabilities', v_allowed_capabilities,
    'academic_year', CASE WHEN v_acad_year.id IS NOT NULL THEN
      jsonb_build_object(
        'id', v_acad_year.id,
        'name', v_acad_year.name,
        'start_date', v_acad_year.start_date,
        'end_date', v_acad_year.end_date
      ) ELSE NULL END,
    'classes', v_classes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_get_school_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_get_school_context() TO authenticated, anon;


-- 2. Action RPC: ai_action_enroll_student
CREATE OR REPLACE FUNCTION public.ai_action_enroll_student(
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_caller_role TEXT;

  v_first_name TEXT;
  v_last_name TEXT;
  v_gender TEXT;
  v_dob DATE;
  v_admission_no TEXT;
  v_roll_no TEXT;

  v_class_input TEXT;
  v_section_input TEXT;
  v_class_id UUID;
  v_section_id UUID;
  v_class_name TEXT;
  v_section_name TEXT;
  v_academic_year_id UUID;

  v_guardian_name TEXT;
  v_guardian_phone TEXT;
  v_guardian_email TEXT;
  v_relationship TEXT;

  v_enroll_result JSONB;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Active SchoolSense session required.';
  END IF;

  v_school_id := (v_sess ->> 'school_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'School context missing from session.';
  END IF;

  IF v_caller_role NOT IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL') THEN
    RAISE EXCEPTION 'Access Denied: Your role (%) does not have permission to enroll students. Student admissions and enrollment are strictly restricted to School Administrators.', v_caller_role;
  END IF;

  v_first_name := TRIM(COALESCE(p_payload->>'firstName', p_payload->>'first_name', ''));
  v_last_name  := NULLIF(TRIM(COALESCE(p_payload->>'lastName', p_payload->>'last_name', '')), '');
  v_gender     := UPPER(COALESCE(NULLIF(TRIM(p_payload->>'gender'), ''), 'MALE'));
  v_admission_no := NULLIF(TRIM(COALESCE(p_payload->>'admissionNumber', p_payload->>'admission_number', '')), '');
  v_roll_no    := NULLIF(TRIM(COALESCE(p_payload->>'rollNumber', p_payload->>'roll_number', '')), '');

  IF v_first_name = '' THEN
    RAISE EXCEPTION 'Student first name is required.';
  END IF;

  BEGIN
    IF p_payload->>'dateOfBirth' IS NOT NULL AND TRIM(p_payload->>'dateOfBirth') <> '' THEN
      v_dob := (p_payload->>'dateOfBirth')::DATE;
    ELSIF p_payload->>'date_of_birth' IS NOT NULL AND TRIM(p_payload->>'date_of_birth') <> '' THEN
      v_dob := (p_payload->>'date_of_birth')::DATE;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_dob := NULL;
  END;

  v_class_input   := TRIM(COALESCE(p_payload->>'className', p_payload->>'class_name', ''));
  v_section_input := TRIM(COALESCE(p_payload->>'sectionName', p_payload->>'section_name', ''));
  
  IF (p_payload->>'classId') IS NOT NULL AND (p_payload->>'classId') <> '' THEN
    v_class_id := (p_payload->>'classId')::UUID;
  END IF;
  IF (p_payload->>'sectionId') IS NOT NULL AND (p_payload->>'sectionId') <> '' THEN
    v_section_id := (p_payload->>'sectionId')::UUID;
  END IF;

  v_guardian_name  := NULLIF(TRIM(COALESCE(p_payload->>'guardianName', p_payload->>'guardian_name', '')), '');
  v_guardian_phone := NULLIF(TRIM(COALESCE(p_payload->>'guardianPhone', p_payload->>'guardian_phone', '')), '');
  v_guardian_email := NULLIF(TRIM(COALESCE(p_payload->>'guardianEmail', p_payload->>'guardian_email', '')), '');
  v_relationship   := UPPER(COALESCE(NULLIF(TRIM(p_payload->>'relationship'), ''), 'FATHER'));

  SELECT id INTO v_academic_year_id
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  IF v_class_id IS NULL AND v_class_input <> '' THEN
    SELECT id, name INTO v_class_id, v_class_name
      FROM public.classes
     WHERE school_id = v_school_id
       AND status = 'ACTIVE'
       AND (
         LOWER(name) = LOWER(v_class_input)
         OR LOWER(code) = LOWER(v_class_input)
         OR name ILIKE '%' || v_class_input || '%'
         OR code ILIKE '%' || v_class_input || '%'
       )
     ORDER BY display_order ASC, name ASC
     LIMIT 1;

    IF v_class_id IS NULL THEN
      SELECT id, name INTO v_class_id, v_class_name
        FROM public.classes
       WHERE school_id = v_school_id
         AND status = 'ACTIVE'
         AND (
           name ~* ('(^|[^0-9])' || regexp_replace(v_class_input, '[^0-9]', '', 'g') || '($|[^0-9])')
         )
       ORDER BY display_order ASC
       LIMIT 1;
    END IF;
  ELSIF v_class_id IS NOT NULL THEN
    SELECT name INTO v_class_name
      FROM public.classes
     WHERE id = v_class_id AND school_id = v_school_id;
  END IF;

  IF v_class_id IS NULL THEN
    RAISE EXCEPTION 'Could not identify class "%" in your school.', v_class_input;
  END IF;

  IF v_section_id IS NULL THEN
    IF v_section_input <> '' THEN
      SELECT id, name INTO v_section_id, v_section_name
        FROM public.sections
       WHERE class_id = v_class_id
         AND school_id = v_school_id
         AND (status = 'ACTIVE' OR status IS NULL)
         AND (
           LOWER(name) = LOWER(v_section_input)
           OR LOWER(code) = LOWER(v_section_input)
           OR name ILIKE '%' || v_section_input || '%'
         )
       ORDER BY name ASC
       LIMIT 1;
    END IF;

    IF v_section_id IS NULL THEN
      SELECT id, name INTO v_section_id, v_section_name
        FROM public.sections
       WHERE class_id = v_class_id
         AND school_id = v_school_id
         AND (status = 'ACTIVE' OR status IS NULL)
       ORDER BY display_order ASC, name ASC
       LIMIT 1;
    END IF;
  ELSE
    SELECT name INTO v_section_name
      FROM public.sections
     WHERE id = v_section_id AND school_id = v_school_id;
  END IF;

  IF v_section_id IS NULL THEN
    RAISE EXCEPTION 'No active section found for % in your school.', v_class_name;
  END IF;

  IF v_roll_no IS NULL THEN
    SELECT COALESCE(
      (
        SELECT MAX(CASE WHEN roll_number ~ '^[0-9]+$' THEN roll_number::INT ELSE 0 END) + 1
          FROM public.student_enrollments
         WHERE section_id = v_section_id
           AND (v_academic_year_id IS NULL OR academic_year_id = v_academic_year_id)
      )::TEXT,
      '1'
    ) INTO v_roll_no;
  END IF;

  v_enroll_result := public.enroll_new_student(
    p_school_id         => v_school_id,
    p_first_name        => v_first_name,
    p_last_name         => v_last_name,
    p_admission_number  => v_admission_no,
    p_section_id        => v_section_id,
    p_class_id          => v_class_id,
    p_academic_year_id  => v_academic_year_id,
    p_roll_number       => v_roll_no,
    p_gender            => v_gender,
    p_date_of_birth     => v_dob,
    p_blood_group       => NULLIF(TRIM(COALESCE(p_payload->>'bloodGroup', p_payload->>'blood_group', '')), ''),
    p_guardian_name     => v_guardian_name,
    p_guardian_phone    => v_guardian_phone,
    p_guardian_email    => v_guardian_email,
    p_relationship      => v_relationship
  );

  RETURN jsonb_build_object(
    'success', true,
    'studentId', v_enroll_result->>'student_id',
    'admissionNumber', v_enroll_result->>'admission_number',
    'studentName', TRIM(v_first_name || ' ' || COALESCE(v_last_name, '')),
    'className', v_class_name,
    'sectionName', v_section_name,
    'rollNumber', v_roll_no,
    'guardianName', v_guardian_name,
    'guardianPhone', v_guardian_phone,
    'message', 'Student ' || TRIM(v_first_name || ' ' || COALESCE(v_last_name, '')) || ' was successfully enrolled in ' || v_class_name || '-' || v_section_name || '!'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_action_enroll_student(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_action_enroll_student(JSONB) TO authenticated, anon;


-- 3. Action RPC: ai_action_mark_attendance (Faculty & Admin)
CREATE OR REPLACE FUNCTION public.ai_action_mark_attendance(
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_user_id UUID;
  v_caller_role TEXT;
  v_acad_year_id UUID;

  v_class_input TEXT;
  v_section_input TEXT;
  v_class_id UUID;
  v_section_id UUID;
  v_class_name TEXT;
  v_section_name TEXT;
  v_target_date DATE;
  v_absent_rolls TEXT[];
  v_absent_input TEXT;

  v_student RECORD;
  v_is_absent BOOLEAN;
  v_total_marked INT := 0;
  v_present_count INT := 0;
  v_absent_count INT := 0;
  v_absent_students JSONB := '[]'::JSONB;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_user_id     := (v_sess ->> 'user_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_caller_role NOT IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'TEACHER', 'CLASS_TEACHER', 'STAFF') THEN
    RAISE EXCEPTION 'Access Denied: Your role (%) is not authorized to mark attendance.', v_caller_role;
  END IF;

  SELECT id INTO v_acad_year_id
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  v_class_input   := TRIM(COALESCE(p_payload->>'className', p_payload->>'class_name', ''));
  v_section_input := TRIM(COALESCE(p_payload->>'sectionName', p_payload->>'section_name', ''));

  BEGIN
    v_target_date := COALESCE((p_payload->>'date')::DATE, CURRENT_DATE);
  EXCEPTION WHEN OTHERS THEN
    v_target_date := CURRENT_DATE;
  END;

  SELECT id, name INTO v_class_id, v_class_name
    FROM public.classes
   WHERE school_id = v_school_id
     AND status = 'ACTIVE'
     AND (
       LOWER(name) = LOWER(v_class_input)
       OR LOWER(code) = LOWER(v_class_input)
       OR name ILIKE '%' || v_class_input || '%'
       OR name ~* ('(^|[^0-9])' || regexp_replace(v_class_input, '[^0-9]', '', 'g') || '($|[^0-9])')
     )
   ORDER BY display_order ASC, name ASC
   LIMIT 1;

  IF v_class_id IS NULL THEN
    RAISE EXCEPTION 'Class "%" not found in your school.', v_class_input;
  END IF;

  IF v_section_input <> '' THEN
    SELECT id, name INTO v_section_id, v_section_name
      FROM public.sections
     WHERE class_id = v_class_id
       AND school_id = v_school_id
       AND (status = 'ACTIVE' OR status IS NULL)
       AND (
         LOWER(name) = LOWER(v_section_input)
         OR LOWER(code) = LOWER(v_section_input)
         OR name ILIKE '%' || v_section_input || '%'
       )
     ORDER BY name ASC
     LIMIT 1;
  END IF;

  IF v_section_id IS NULL THEN
    SELECT id, name INTO v_section_id, v_section_name
      FROM public.sections
     WHERE class_id = v_class_id
       AND school_id = v_school_id
       AND (status = 'ACTIVE' OR status IS NULL)
     ORDER BY display_order ASC, name ASC
     LIMIT 1;
  END IF;

  IF v_section_id IS NULL THEN
    RAISE EXCEPTION 'No active section found for class %.', v_class_name;
  END IF;

  IF jsonb_typeof(p_payload->'absentRolls') = 'array' THEN
    SELECT ARRAY(SELECT jsonb_array_elements_text(p_payload->'absentRolls')) INTO v_absent_rolls;
  ELSIF (p_payload->>'absentRolls') IS NOT NULL THEN
    v_absent_input := p_payload->>'absentRolls';
    v_absent_rolls := string_to_array(regexp_replace(v_absent_input, '[^0-9,]', '', 'g'), ',');
  ELSE
    v_absent_rolls := ARRAY[]::TEXT[];
  END IF;

  FOR v_student IN
    SELECT se.student_id, se.roll_number, st.first_name, st.last_name
      FROM public.student_enrollments se
      JOIN public.students st ON st.id = se.student_id
     WHERE se.section_id = v_section_id
       AND se.school_id = v_school_id
       AND se.status = 'ACTIVE'
     ORDER BY CASE WHEN se.roll_number ~ '^[0-9]+$' THEN se.roll_number::INT ELSE 9999 END
  LOOP
    v_total_marked := v_total_marked + 1;
    v_is_absent := (v_student.roll_number = ANY(v_absent_rolls));

    IF v_is_absent THEN
      v_absent_count := v_absent_count + 1;
      v_absent_students := v_absent_students || jsonb_build_object(
        'studentId', v_student.student_id,
        'rollNumber', v_student.roll_number,
        'studentName', TRIM(v_student.first_name || ' ' || COALESCE(v_student.last_name, ''))
      );

      INSERT INTO public.attendance (
        school_id, section_id, student_id, academic_year_id, date, status, marked_by_id, remarks
      ) VALUES (
        v_school_id, v_section_id, v_student.student_id, v_acad_year_id, v_target_date, 'ABSENT', v_user_id, 'Marked ABSENT via Sense AI Copilot'
      )
      ON CONFLICT (student_id, date) DO UPDATE SET
        status = 'ABSENT',
        marked_by_id = v_user_id,
        remarks = 'Updated to ABSENT via Sense AI Copilot',
        updated_at = NOW();
    ELSE
      v_present_count := v_present_count + 1;

      INSERT INTO public.attendance (
        school_id, section_id, student_id, academic_year_id, date, status, marked_by_id, remarks
      ) VALUES (
        v_school_id, v_section_id, v_student.student_id, v_acad_year_id, v_target_date, 'PRESENT', v_user_id, 'Marked PRESENT via Sense AI Copilot'
      )
      ON CONFLICT (student_id, date) DO UPDATE SET
        status = 'PRESENT',
        marked_by_id = v_user_id,
        updated_at = NOW();
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'className', v_class_name,
    'sectionName', v_section_name,
    'date', v_target_date,
    'totalEnrolled', v_total_marked,
    'presentCount', v_present_count,
    'absentCount', v_absent_count,
    'absentStudents', v_absent_students,
    'attendancePercentage', ROUND(CASE WHEN v_total_marked > 0 THEN (v_present_count::NUMERIC / v_total_marked * 100) ELSE 0 END, 1),
    'message', 'Attendance recorded for ' || v_class_name || '-' || v_section_name || ' (' || v_present_count || ' Present, ' || v_absent_count || ' Absent).'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_action_mark_attendance(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_action_mark_attendance(JSONB) TO authenticated, anon;


-- 4. Action RPC: ai_action_post_homework (Faculty & Admin)
CREATE OR REPLACE FUNCTION public.ai_action_post_homework(
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_user_id UUID;
  v_caller_role TEXT;
  v_acad_year_id UUID;

  v_class_input TEXT;
  v_section_input TEXT;
  v_subject_input TEXT;
  v_title TEXT;
  v_desc TEXT;
  v_due_date DATE;

  v_class_id UUID;
  v_section_id UUID;
  v_subject_id UUID;
  v_class_name TEXT;
  v_section_name TEXT;
  v_subject_name TEXT;
  v_homework_id UUID;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_user_id     := (v_sess ->> 'user_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_caller_role NOT IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'TEACHER', 'CLASS_TEACHER') THEN
    RAISE EXCEPTION 'Access Denied: Your role (%) is not authorized to post homework.', v_caller_role;
  END IF;

  SELECT id INTO v_acad_year_id
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  v_class_input   := TRIM(COALESCE(p_payload->>'className', p_payload->>'class_name', ''));
  v_section_input := TRIM(COALESCE(p_payload->>'sectionName', p_payload->>'section_name', ''));
  v_subject_input := TRIM(COALESCE(p_payload->>'subjectName', p_payload->>'subject_name', ''));
  v_title         := TRIM(COALESCE(p_payload->>'title', ''));
  v_desc          := TRIM(COALESCE(p_payload->>'description', p_payload->>'content', ''));

  IF v_title = '' THEN
    v_title := COALESCE(NULLIF(v_desc, ''), 'Daily Homework Assignment');
  END IF;

  BEGIN
    v_due_date := COALESCE((p_payload->>'dueDate')::DATE, CURRENT_DATE + 1);
  EXCEPTION WHEN OTHERS THEN
    v_due_date := CURRENT_DATE + 1;
  END;

  SELECT id, name INTO v_class_id, v_class_name
    FROM public.classes
   WHERE school_id = v_school_id
     AND status = 'ACTIVE'
     AND (
       LOWER(name) = LOWER(v_class_input)
       OR name ILIKE '%' || v_class_input || '%'
       OR name ~* ('(^|[^0-9])' || regexp_replace(v_class_input, '[^0-9]', '', 'g') || '($|[^0-9])')
     )
   ORDER BY display_order ASC, name ASC
   LIMIT 1;

  IF v_class_id IS NULL THEN
    RAISE EXCEPTION 'Class "%" not found.', v_class_input;
  END IF;

  SELECT id, name INTO v_section_id, v_section_name
    FROM public.sections
   WHERE class_id = v_class_id
     AND school_id = v_school_id
     AND (status = 'ACTIVE' OR status IS NULL)
   ORDER BY display_order ASC, name ASC
   LIMIT 1;

  IF v_subject_input <> '' THEN
    SELECT id, name INTO v_subject_id, v_subject_name
      FROM public.subjects
     WHERE school_id = v_school_id
       AND (LOWER(name) = LOWER(v_subject_input) OR name ILIKE '%' || v_subject_input || '%')
     LIMIT 1;
  END IF;

  IF v_subject_id IS NULL THEN
    SELECT id, name INTO v_subject_id, v_subject_name
      FROM public.subjects
     WHERE school_id = v_school_id
     ORDER BY name ASC
     LIMIT 1;
  END IF;

  IF v_subject_id IS NULL THEN
    INSERT INTO public.subjects (school_id, name, code)
    VALUES (v_school_id, 'General Studies', 'GEN')
    RETURNING id, name INTO v_subject_id, v_subject_name;
  END IF;

  INSERT INTO public.homework (
    school_id, section_id, subject_id, academic_year_id, assigned_by_id, title, description, due_date, status
  ) VALUES (
    v_school_id, v_section_id, v_subject_id, v_acad_year_id, v_user_id, v_title, v_desc, v_due_date, 'ACTIVE'
  )
  RETURNING id INTO v_homework_id;

  RETURN jsonb_build_object(
    'success', true,
    'homeworkId', v_homework_id,
    'title', v_title,
    'subjectName', v_subject_name,
    'className', v_class_name,
    'sectionName', v_section_name,
    'dueDate', v_due_date,
    'description', v_desc,
    'message', 'Homework "' || v_title || '" posted for ' || v_class_name || '-' || v_section_name || ' (Due: ' || v_due_date || ').'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_action_post_homework(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_action_post_homework(JSONB) TO authenticated, anon;


-- 5. Action RPC: ai_action_publish_notice (Faculty & Admin)
CREATE OR REPLACE FUNCTION public.ai_action_publish_notice(
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_user_id UUID;
  v_caller_role TEXT;
  v_acad_year_id UUID;

  v_title TEXT;
  v_content TEXT;
  v_audience TEXT;
  v_notice_id UUID;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_user_id     := (v_sess ->> 'user_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_caller_role NOT IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'TEACHER', 'CLASS_TEACHER') THEN
    RAISE EXCEPTION 'Access Denied: Your role (%) is not authorized to publish notices.', v_caller_role;
  END IF;

  SELECT id INTO v_acad_year_id
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  v_title    := TRIM(COALESCE(p_payload->>'title', 'School Notice'));
  v_content  := TRIM(COALESCE(p_payload->>'content', p_payload->>'description', ''));
  v_audience := UPPER(COALESCE(p_payload->>'targetAudience', 'ALL'));

  IF v_content = '' THEN
    RAISE EXCEPTION 'Notice content is required.';
  END IF;

  INSERT INTO public.notices (
    school_id, academic_year_id, published_by_id, title, content, target_audience, status, publish_date
  ) VALUES (
    v_school_id, v_acad_year_id, v_user_id, v_title, v_content, ARRAY[v_audience]::TEXT[], 'PUBLISHED', NOW()
  )
  RETURNING id INTO v_notice_id;

  RETURN jsonb_build_object(
    'success', true,
    'noticeId', v_notice_id,
    'title', v_title,
    'targetAudience', v_audience,
    'message', 'Notice "' || v_title || '" published successfully to ' || v_audience || '.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_action_publish_notice(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_action_publish_notice(JSONB) TO authenticated, anon;


-- 6. Action RPC: ai_action_collect_fee (Fee Manager & Admin)
CREATE OR REPLACE FUNCTION public.ai_action_collect_fee(
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_caller_role TEXT;
  v_user_id UUID;

  v_student_q TEXT;
  v_amount NUMERIC(10, 2);
  v_method TEXT;
  v_remarks TEXT;

  v_student RECORD;
  v_invoice RECORD;
  v_new_paid NUMERIC(10, 2);
  v_new_bal NUMERIC(10, 2);
  v_new_status TEXT;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_user_id     := (v_sess ->> 'user_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_caller_role NOT IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'FEE_MANAGER') THEN
    RAISE EXCEPTION 'Access Denied: Only School Administrators and Fee Managers can record fee collections.', v_caller_role;
  END IF;

  v_student_q := TRIM(COALESCE(p_payload->>'studentQuery', p_payload->>'studentName', p_payload->>'admissionNumber', ''));
  v_amount    := COALESCE((p_payload->>'amount')::NUMERIC, 0);
  v_method    := UPPER(COALESCE(p_payload->>'paymentMethod', 'CASH'));
  v_remarks   := COALESCE(p_payload->>'remarks', 'Collected via Sense AI');

  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'Please provide a valid payment amount greater than 0.';
  END IF;

  SELECT s.id, s.admission_number, TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS full_name
    INTO v_student
    FROM public.students s
   WHERE s.school_id = v_school_id
     AND (
       s.admission_number ILIKE '%' || v_student_q || '%'
       OR s.first_name ILIKE '%' || v_student_q || '%'
       OR (s.first_name || ' ' || COALESCE(s.last_name, '')) ILIKE '%' || v_student_q || '%'
     )
   LIMIT 1;

  IF v_student.id IS NULL THEN
    RAISE EXCEPTION 'Student "%" not found in this school.', v_student_q;
  END IF;

  SELECT id, invoice_number, total_amount, paid_amount, balance_amount
    INTO v_invoice
    FROM public.student_fee_invoices
   WHERE school_id = v_school_id
     AND student_id = v_student.id
     AND balance_amount > 0
   ORDER BY due_date ASC, created_at ASC
   LIMIT 1;

  IF v_invoice.id IS NULL THEN
    RAISE EXCEPTION 'No pending or unpaid fee invoices found for student %.', v_student.full_name;
  END IF;

  v_new_paid := v_invoice.paid_amount + v_amount;
  v_new_bal  := GREATEST(0, v_invoice.total_amount - v_new_paid);
  v_new_status := CASE WHEN v_new_bal <= 0 THEN 'PAID' ELSE 'PARTIAL' END;

  UPDATE public.student_fee_invoices
     SET paid_amount = v_new_paid,
         balance_amount = v_new_bal,
         status = v_new_status,
         updated_at = NOW()
   WHERE id = v_invoice.id;

  RETURN jsonb_build_object(
    'success', true,
    'studentName', v_student.full_name,
    'admissionNumber', v_student.admission_number,
    'invoiceNumber', v_invoice.invoice_number,
    'amountCollected', v_amount,
    'paymentMethod', v_method,
    'remainingBalance', v_new_bal,
    'status', v_new_status,
    'message', 'Payment of ₹' || v_amount || ' successfully recorded for ' || v_student.full_name || ' (Invoice: ' || v_invoice.invoice_number || '). Remaining balance: ₹' || v_new_bal || '.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_action_collect_fee(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_action_collect_fee(JSONB) TO authenticated, anon;


-- 7. Search Helper RPC: ai_search_students
CREATE OR REPLACE FUNCTION public.ai_search_students(
  p_query TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_user_id UUID;
  v_caller_role TEXT;
  v_results JSONB;
  v_clean_q TEXT;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_user_id     := (v_sess ->> 'user_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'School context missing from session.';
  END IF;

  v_clean_q := TRIM(COALESCE(p_query, ''));
  IF LENGTH(v_clean_q) < 1 THEN
    RETURN '[]'::JSONB;
  END IF;

  IF v_caller_role IN ('GUARDIAN', 'PARENT') THEN
    SELECT COALESCE(jsonb_agg(sub), '[]'::JSONB)
      INTO v_results
      FROM (
        SELECT
          s.id AS "studentId",
          s.admission_number AS "admissionNumber",
          TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS "studentName",
          s.gender AS "gender",
          s.date_of_birth AS "dateOfBirth",
          s.emergency_contact_name AS "guardianName",
          s.emergency_contact_phone AS "guardianPhone",
          c.name AS "className",
          sec.name AS "sectionName",
          se.roll_number AS "rollNumber",
          s.status AS "status"
        FROM public.students s
        JOIN public.student_guardians sg ON sg.student_id = s.id
        JOIN public.guardians g ON g.id = sg.guardian_id
        LEFT JOIN public.student_enrollments se ON se.student_id = s.id AND se.status = 'ACTIVE'
        LEFT JOIN public.classes c ON c.id = se.class_id
        LEFT JOIN public.sections sec ON sec.id = se.section_id
        WHERE s.school_id = v_school_id
          AND g.user_id = v_user_id
          AND (
            s.admission_number ILIKE '%' || v_clean_q || '%'
            OR s.first_name ILIKE '%' || v_clean_q || '%'
            OR s.last_name ILIKE '%' || v_clean_q || '%'
            OR (s.first_name || ' ' || COALESCE(s.last_name, '')) ILIKE '%' || v_clean_q || '%'
          )
        LIMIT 6
      ) sub;
    RETURN v_results;
  END IF;

  SELECT COALESCE(jsonb_agg(sub), '[]'::JSONB)
    INTO v_results
    FROM (
      SELECT
        s.id AS "studentId",
        s.admission_number AS "admissionNumber",
        TRIM(s.first_name || ' ' || COALESCE(s.last_name, '')) AS "studentName",
        s.gender AS "gender",
        s.date_of_birth AS "dateOfBirth",
        s.emergency_contact_name AS "guardianName",
        s.emergency_contact_phone AS "guardianPhone",
        c.name AS "className",
        sec.name AS "sectionName",
        se.roll_number AS "rollNumber",
        s.status AS "status"
      FROM public.students s
      LEFT JOIN public.student_enrollments se ON se.student_id = s.id AND se.status = 'ACTIVE'
      LEFT JOIN public.classes c ON c.id = se.class_id
      LEFT JOIN public.sections sec ON sec.id = se.section_id
      WHERE s.school_id = v_school_id
        AND (
          s.admission_number ILIKE '%' || v_clean_q || '%'
          OR s.first_name ILIKE '%' || v_clean_q || '%'
          OR s.last_name ILIKE '%' || v_clean_q || '%'
          OR (s.first_name || ' ' || COALESCE(s.last_name, '')) ILIKE '%' || v_clean_q || '%'
          OR s.emergency_contact_phone ILIKE '%' || v_clean_q || '%'
          OR s.emergency_contact_name ILIKE '%' || v_clean_q || '%'
          OR (se.roll_number = v_clean_q AND c.name ILIKE '%' || v_clean_q || '%')
        )
      ORDER BY s.created_at DESC
      LIMIT 6
    ) sub;

  RETURN v_results;
END;
$$;

REVOKE ALL ON FUNCTION public.ai_search_students(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_search_students(TEXT) TO authenticated, anon;


-- 8. Universal Data Query RPC: ai_query_school_data
CREATE OR REPLACE FUNCTION public.ai_query_school_data(
  p_topic TEXT,
  p_params JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_sess JSONB;
  v_school_id UUID;
  v_caller_role TEXT;
  v_user_id UUID;
  v_result JSONB := '{}'::JSONB;
  v_target_date DATE;
  v_acad_year_id UUID;
BEGIN
  v_sess := public.current_session();
  IF v_sess IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Valid SchoolSense session required.';
  END IF;

  v_school_id   := (v_sess ->> 'school_id')::UUID;
  v_caller_role := UPPER(COALESCE(public.current_app_role(), v_sess ->> 'role', v_sess ->> 'role_code', ''));
  v_user_id     := (v_sess ->> 'user_id')::UUID;

  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'School context missing from session.';
  END IF;

  SELECT id INTO v_acad_year_id
    FROM public.academic_years
   WHERE school_id = v_school_id
   ORDER BY is_current DESC, start_date DESC
   LIMIT 1;

  -- TOPIC 1: FEES
  IF UPPER(p_topic) = 'FEES' THEN
    IF v_caller_role IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'FEE_MANAGER') THEN
      SELECT jsonb_build_object(
        'topic', 'FEES',
        'roleAccess', v_caller_role,
        'totalExpected', COALESCE(SUM(total_amount), 0),
        'totalCollected', COALESCE(SUM(paid_amount), 0),
        'totalPendingDues', COALESCE(SUM(balance_amount), 0),
        'unpaidInvoicesCount', COUNT(*) FILTER (WHERE status IN ('UNPAID', 'OVERDUE', 'PARTIAL') AND balance_amount > 0),
        'paidInvoicesCount', COUNT(*) FILTER (WHERE status = 'PAID'),
        'collectionPercentage', ROUND(CASE WHEN SUM(total_amount) > 0 THEN (SUM(paid_amount) / SUM(total_amount) * 100) ELSE 0 END, 1),
        'topDefaulters', COALESCE((
          SELECT jsonb_agg(d_sub)
          FROM (
            SELECT
              TRIM(st.first_name || ' ' || COALESCE(st.last_name, '')) AS "studentName",
              st.admission_number AS "admissionNumber",
              c.name AS "className",
              inv.balance_amount AS "dueAmount",
              inv.due_date AS "dueDate",
              st.emergency_contact_phone AS "guardianPhone"
            FROM public.student_fee_invoices inv
            JOIN public.students st ON st.id = inv.student_id
            LEFT JOIN public.student_enrollments se ON se.student_id = st.id AND se.status = 'ACTIVE'
            LEFT JOIN public.classes c ON c.id = se.class_id
            WHERE inv.school_id = v_school_id
              AND inv.balance_amount > 0
              AND inv.status IN ('UNPAID', 'OVERDUE', 'PARTIAL')
            ORDER BY inv.balance_amount DESC
            LIMIT 8
          ) d_sub
        ), '[]'::JSONB),
        'classSummary', COALESCE((
          SELECT jsonb_agg(c_sub)
          FROM (
            SELECT
              COALESCE(c.name, 'Unassigned') AS "className",
              COUNT(*) AS "pendingCount",
              COALESCE(SUM(inv.balance_amount), 0) AS "classPendingDue"
            FROM public.student_fee_invoices inv
            JOIN public.students st ON st.id = inv.student_id
            LEFT JOIN public.student_enrollments se ON se.student_id = st.id AND se.status = 'ACTIVE'
            LEFT JOIN public.classes c ON c.id = se.class_id
            WHERE inv.school_id = v_school_id
              AND inv.balance_amount > 0
            GROUP BY c.name
            ORDER BY SUM(inv.balance_amount) DESC
            LIMIT 6
          ) c_sub
        ), '[]'::JSONB)
      ) INTO v_result
      FROM public.student_fee_invoices
      WHERE school_id = v_school_id;

    ELSIF v_caller_role IN ('GUARDIAN', 'PARENT') THEN
      SELECT jsonb_build_object(
        'topic', 'FEES',
        'isParentView', true,
        'myChildrenDues', COALESCE(SUM(inv.balance_amount), 0),
        'invoices', COALESCE(jsonb_agg(jsonb_build_object(
          'invoiceNumber', inv.invoice_number,
          'studentName', st.first_name || ' ' || COALESCE(st.last_name, ''),
          'amount', inv.total_amount,
          'dueAmount', inv.balance_amount,
          'dueDate', inv.due_date,
          'status', inv.status
        )), '[]'::JSONB)
      ) INTO v_result
      FROM public.student_fee_invoices inv
      JOIN public.students st ON st.id = inv.student_id
      JOIN public.student_guardians sg ON sg.student_id = st.id
      JOIN public.guardians g ON g.id = sg.guardian_id
      WHERE inv.school_id = v_school_id
        AND g.user_id = v_user_id;

    ELSE
      v_result := jsonb_build_object(
        'topic', 'FEES',
        'denied', true,
        'error', 'Access Denied: Institutional fee collections, balances, and defaulters are confidential to School Administrators and Fee Managers. Your account (' || v_caller_role || ') does not have financial ledger permissions.'
      );
    END IF;

  -- TOPIC 2: ATTENDANCE
  ELSIF UPPER(p_topic) = 'ATTENDANCE' THEN
    BEGIN
      v_target_date := COALESCE((p_params->>'date')::DATE, CURRENT_DATE);
    EXCEPTION WHEN OTHERS THEN
      v_target_date := CURRENT_DATE;
    END;

    IF v_caller_role IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'TEACHER', 'CLASS_TEACHER', 'STAFF') THEN
      SELECT jsonb_build_object(
        'topic', 'ATTENDANCE',
        'date', v_target_date,
        'totalMarked', COUNT(*),
        'presentCount', COUNT(*) FILTER (WHERE UPPER(status) = 'PRESENT'),
        'absentCount', COUNT(*) FILTER (WHERE UPPER(status) = 'ABSENT'),
        'lateCount', COUNT(*) FILTER (WHERE UPPER(status) = 'LATE'),
        'attendancePercentage', ROUND(CASE WHEN COUNT(*) > 0 THEN (COUNT(*) FILTER (WHERE UPPER(status) = 'PRESENT')::NUMERIC / COUNT(*) * 100) ELSE 0 END, 1),
        'classBreakdown', COALESCE((
          SELECT jsonb_agg(cb_sub)
          FROM (
            SELECT
              c.name AS "className",
              COUNT(*) FILTER (WHERE UPPER(a.status) = 'PRESENT') AS "present",
              COUNT(*) FILTER (WHERE UPPER(a.status) = 'ABSENT') AS "absent"
            FROM public.attendance a
            JOIN public.student_enrollments se ON se.student_id = a.student_id AND se.status = 'ACTIVE'
            JOIN public.classes c ON c.id = se.class_id
            WHERE a.school_id = v_school_id
              AND a.date = v_target_date
            GROUP BY c.name
            ORDER BY c.name ASC
          ) cb_sub
        ), '[]'::JSONB)
      ) INTO v_result
      FROM public.attendance
      WHERE school_id = v_school_id
        AND date = v_target_date;

    ELSIF v_caller_role IN ('GUARDIAN', 'PARENT') THEN
      SELECT jsonb_build_object(
        'topic', 'ATTENDANCE',
        'isParentView', true,
        'date', v_target_date,
        'childrenAttendance', COALESCE(jsonb_agg(jsonb_build_object(
          'studentName', st.first_name || ' ' || COALESCE(st.last_name, ''),
          'status', a.status,
          'date', a.date,
          'remarks', a.remarks
        )), '[]'::JSONB)
      ) INTO v_result
      FROM public.attendance a
      JOIN public.students st ON st.id = a.student_id
      JOIN public.student_guardians sg ON sg.student_id = st.id
      JOIN public.guardians g ON g.id = sg.guardian_id
      WHERE a.school_id = v_school_id
        AND a.date = v_target_date
        AND g.user_id = v_user_id;

    ELSE
      v_result := jsonb_build_object(
        'topic', 'ATTENDANCE',
        'denied', true,
        'error', 'Access Denied: Attendance records are restricted to Academic Faculty and School Administrators.'
      );
    END IF;

  -- TOPIC 3: OVERVIEW / CAMPUS METRICS
  ELSIF UPPER(p_topic) IN ('OVERVIEW', 'METRICS', 'CAMPUS') THEN
    IF v_caller_role IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL') THEN
      SELECT jsonb_build_object(
        'topic', 'OVERVIEW',
        'roleAccess', 'ADMIN',
        'totalStudents', (SELECT COUNT(*) FROM public.students WHERE school_id = v_school_id AND (status = 'ACTIVE' OR status IS NULL)),
        'totalClasses', (SELECT COUNT(*) FROM public.classes WHERE school_id = v_school_id AND status = 'ACTIVE'),
        'totalSections', (SELECT COUNT(*) FROM public.sections WHERE school_id = v_school_id AND (status = 'ACTIVE' OR status IS NULL)),
        'totalStaff', (SELECT COUNT(DISTINCT user_id) FROM public.user_school_roles WHERE school_id = v_school_id AND status = 'ACTIVE'),
        'todayAttendancePercentage', COALESCE((
          SELECT ROUND((COUNT(*) FILTER (WHERE UPPER(status) = 'PRESENT')::NUMERIC / NULLIF(COUNT(*), 0) * 100), 1)
          FROM public.attendance
          WHERE school_id = v_school_id AND date = CURRENT_DATE
        ), 0),
        'pendingFeeDues', COALESCE((
          SELECT SUM(balance_amount)
          FROM public.student_fee_invoices
          WHERE school_id = v_school_id AND balance_amount > 0
        ), 0),
        'openComplaints', COALESCE((
          SELECT COUNT(*)
          FROM public.complaints
          WHERE school_id = v_school_id AND UPPER(status) NOT IN ('RESOLVED', 'CLOSED')
        ), 0)
      ) INTO v_result;

    ELSIF v_caller_role = 'FEE_MANAGER' THEN
      SELECT jsonb_build_object(
        'topic', 'OVERVIEW',
        'roleAccess', 'FEE_MANAGER',
        'totalStudents', (SELECT COUNT(*) FROM public.students WHERE school_id = v_school_id AND (status = 'ACTIVE' OR status IS NULL)),
        'totalPendingDues', COALESCE((
          SELECT SUM(balance_amount)
          FROM public.student_fee_invoices
          WHERE school_id = v_school_id AND balance_amount > 0
        ), 0),
        'totalCollected', COALESCE((
          SELECT SUM(paid_amount)
          FROM public.student_fee_invoices
          WHERE school_id = v_school_id
        ), 0),
        'unpaidInvoicesCount', COALESCE((
          SELECT COUNT(*)
          FROM public.student_fee_invoices
          WHERE school_id = v_school_id AND balance_amount > 0 AND status IN ('UNPAID', 'OVERDUE', 'PARTIAL')
        ), 0)
      ) INTO v_result;

    ELSIF v_caller_role IN ('TEACHER', 'CLASS_TEACHER', 'STAFF') THEN
      SELECT jsonb_build_object(
        'topic', 'OVERVIEW',
        'roleAccess', 'TEACHER',
        'totalStudents', (SELECT COUNT(*) FROM public.students WHERE school_id = v_school_id AND (status = 'ACTIVE' OR status IS NULL)),
        'totalClasses', (SELECT COUNT(*) FROM public.classes WHERE school_id = v_school_id AND status = 'ACTIVE'),
        'todayAttendancePercentage', COALESCE((
          SELECT ROUND((COUNT(*) FILTER (WHERE UPPER(status) = 'PRESENT')::NUMERIC / NULLIF(COUNT(*), 0) * 100), 1)
          FROM public.attendance
          WHERE school_id = v_school_id AND date = CURRENT_DATE
        ), 0),
        'openComplaints', COALESCE((
          SELECT COUNT(*)
          FROM public.complaints
          WHERE school_id = v_school_id AND UPPER(status) NOT IN ('RESOLVED', 'CLOSED')
        ), 0)
      ) INTO v_result;

    ELSIF v_caller_role IN ('GUARDIAN', 'PARENT') THEN
      SELECT jsonb_build_object(
        'topic', 'OVERVIEW',
        'roleAccess', 'PARENT',
        'myChildrenCount', (
          SELECT COUNT(*)
          FROM public.student_guardians sg
          JOIN public.guardians g ON g.id = sg.guardian_id
          WHERE g.user_id = v_user_id
        ),
        'myPendingDues', COALESCE((
          SELECT SUM(inv.balance_amount)
          FROM public.student_fee_invoices inv
          JOIN public.student_guardians sg ON sg.student_id = inv.student_id
          JOIN public.guardians g ON g.id = sg.guardian_id
          WHERE g.user_id = v_user_id AND inv.school_id = v_school_id
        ), 0)
      ) INTO v_result;

    ELSE
      v_result := jsonb_build_object('topic', 'OVERVIEW', 'school_id', v_school_id);
    END IF;

  -- TOPIC 4: NOTICES
  ELSIF UPPER(p_topic) = 'NOTICES' THEN
    SELECT jsonb_build_object(
      'topic', 'NOTICES',
      'recentNotices', COALESCE((
        SELECT jsonb_agg(n_sub)
        FROM (
          SELECT
            id,
            title,
            SUBSTRING(content FROM 1 FOR 140) AS "snippet",
            target_audience AS "targetAudience",
            created_at AS "publishedAt"
          FROM public.notices
          WHERE school_id = v_school_id
          ORDER BY created_at DESC
          LIMIT 5
        ) n_sub
      ), '[]'::JSONB)
    ) INTO v_result;

  -- TOPIC 5: HOMEWORK
  ELSIF UPPER(p_topic) = 'HOMEWORK' THEN
    SELECT jsonb_build_object(
      'topic', 'HOMEWORK',
      'activeHomework', COALESCE((
        SELECT jsonb_agg(hw_sub)
        FROM (
          SELECT
            hw.id,
            hw.title,
            hw.description,
            hw.due_date AS "dueDate",
            c.name AS "className",
            sec.name AS "sectionName",
            s.name AS "subjectName",
            hw.created_at AS "assignedAt"
          FROM public.homework hw
          JOIN public.sections sec ON sec.id = hw.section_id
          JOIN public.classes c ON c.id = sec.class_id
          LEFT JOIN public.subjects s ON s.id = hw.subject_id
          WHERE hw.school_id = v_school_id
            AND hw.status = 'ACTIVE'
          ORDER BY hw.created_at DESC
          LIMIT 6
        ) hw_sub
      ), '[]'::JSONB)
    ) INTO v_result;

  -- TOPIC 6: COMPLAINTS
  ELSIF UPPER(p_topic) = 'COMPLAINTS' THEN
    IF v_caller_role IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL', 'TEACHER', 'CLASS_TEACHER') THEN
      SELECT jsonb_build_object(
        'topic', 'COMPLAINTS',
        'totalOpen', COUNT(*) FILTER (WHERE UPPER(status) NOT IN ('RESOLVED', 'CLOSED')),
        'totalResolved', COUNT(*) FILTER (WHERE UPPER(status) = 'RESOLVED'),
        'recentComplaints', COALESCE((
          SELECT jsonb_agg(c_sub)
          FROM (
            SELECT
              id,
              title,
              status,
              priority,
              created_at AS "createdAt"
            FROM public.complaints
            WHERE school_id = v_school_id
            ORDER BY created_at DESC
            LIMIT 5
          ) c_sub
        ), '[]'::JSONB)
      ) INTO v_result
      FROM public.complaints
      WHERE school_id = v_school_id;

    ELSIF v_caller_role IN ('GUARDIAN', 'PARENT') THEN
      SELECT jsonb_build_object(
        'topic', 'COMPLAINTS',
        'isParentView', true,
        'myTickets', COALESCE((
          SELECT jsonb_agg(c_sub)
          FROM (
            SELECT
              id,
              title,
              status,
              created_at AS "createdAt"
            FROM public.complaints
            WHERE school_id = v_school_id
              AND created_by = v_user_id
            ORDER BY created_at DESC
            LIMIT 5
          ) c_sub
        ), '[]'::JSONB)
      ) INTO v_result;
    ELSE
      v_result := jsonb_build_object('topic', 'COMPLAINTS', 'denied', true);
    END IF;

  ELSE
    v_result := jsonb_build_object('error', 'Unknown query topic: ' || p_topic);
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.ai_query_school_data(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ai_query_school_data(TEXT, JSONB) TO authenticated, anon;
