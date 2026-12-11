import { Injectable, inject, signal } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { AuthService } from './auth.service';
import { environment } from '../../../environments/environment';

export type ActionType =
  | 'ENROLL_STUDENT'
  | 'MARK_ATTENDANCE'
  | 'POST_HOMEWORK'
  | 'COLLECT_FEE'
  | 'PUBLISH_NOTICE';

export interface ActionProposal {
  type: ActionType;
  title: string;
  data: any;
  previewText: string;
}

export interface StudentSearchResult {
  studentId: string;
  admissionNumber: string;
  studentName: string;
  className: string;
  sectionName: string;
  rollNumber: string;
  guardianName?: string;
  guardianPhone?: string;
}

export interface AiResponse {
  type: 'TEXT' | 'PROPOSAL' | 'SEARCH_RESULTS' | 'NEEDS_API_KEY';
  text?: string;
  proposal?: ActionProposal;
  searchResults?: StudentSearchResult[];
}

export interface SharedChatMessage {
  id: string;
  sender: 'BOT' | 'USER';
  text: string;
  status?: 'ALLOWED' | 'DENIED' | 'OFF_TOPIC' | 'INFO' | 'PROPOSAL' | 'SUCCESS';
  proposal?: ActionProposal;
  actionResult?: any;
  searchResults?: StudentSearchResult[];
  needsApiKey?: boolean;
  timestamp: string;
}

@Injectable({
  providedIn: 'root'
})
export class AiAssistantService {
  private supabase = inject(SupabaseService);
  private auth = inject(AuthService);

  private readonly API_KEY_STORAGE_KEY = 'schoolsense_gemini_api_key';
  private readonly CHAT_HISTORY_STORAGE_KEY = 'schoolsense_sense_chat_history';
  private cachedContext: any = null;

  // Shared reactive conversation state across floating widget & full page
  messages = signal<SharedChatMessage[]>([]);

  constructor() {
    this.loadPersistedMessages();
  }

  private loadPersistedMessages(): void {
    try {
      const stored = localStorage.getItem(this.CHAT_HISTORY_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.messages.set(parsed);
          return;
        }
      }
    } catch {}
    this.resetToWelcome();
  }

  persistMessages(): void {
    try {
      localStorage.setItem(this.CHAT_HISTORY_STORAGE_KEY, JSON.stringify(this.messages().slice(-30)));
    } catch {}
  }

  clearChat(): void {
    localStorage.removeItem(this.CHAT_HISTORY_STORAGE_KEY);
    this.resetToWelcome();
  }

  resetToWelcome(): void {
    const user = this.auth.currentUser();
    const firstName = user?.firstName || 'there';
    const role = (user?.role || this.auth.userRole() || 'Staff').toUpperCase();

    let roleGreeting = '';
    if (this.auth.isAdmin()) {
      roleGreeting = 'You have **Administrator** access. You can enroll new students, check fee revenues & defaulters, view campus attendance %, broadcast notices, and query institutional metrics.';
    } else if (this.auth.isFeeManager()) {
      roleGreeting = 'You have **Fee Manager** access. You can check total collections, outstanding dues, top defaulters list, student fee ledgers, and record fee payments.';
    } else if (this.auth.isTeacher()) {
      roleGreeting = 'You have **Teacher / Faculty** access. You can mark class attendance, post homework assignments, check student rosters, publish class announcements, and view student marks.';
    } else if (this.auth.isParent()) {
      roleGreeting = "You are in the **Parent Portal**. You can check your child's attendance, view homework assignments, check fee dues, and raise complaints.";
    } else {
      roleGreeting = 'Ask me anything about your school operations, attendance, notices, or students.';
    }

    this.messages.set([
      {
        id: 'msg-welcome',
        sender: 'BOT',
        status: 'INFO',
        text: `Hello ${firstName}! I am **Sense**, your autonomous campus AI Copilot.\n\n${roleGreeting}`,
        timestamp: this.formatTime()
      }
    ]);
  }

  private formatTime(): string {
    const d = new Date();
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  getApiKey(): string {
    const stored = (localStorage.getItem(this.API_KEY_STORAGE_KEY) || '').trim();
    if (stored.length > 10) return stored;
    return ((environment as any).geminiApiKey || '').trim();
  }

  setApiKey(key: string): void {
    const trimmed = (key || '').trim();
    if (trimmed) {
      localStorage.setItem(this.API_KEY_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(this.API_KEY_STORAGE_KEY);
    }
  }

  hasApiKey(): boolean {
    return this.getApiKey().length > 10;
  }

  async getSchoolContext(): Promise<any> {
    if (this.cachedContext) return this.cachedContext;
    try {
      const { data, error } = await this.supabase.client.rpc('ai_get_school_context');
      if (error) {
        console.warn('ai_get_school_context error:', error);
        return null;
      }
      this.cachedContext = data;
      return data;
    } catch (err) {
      console.warn('Failed to load AI school context:', err);
      return null;
    }
  }

  async searchStudents(query: string): Promise<StudentSearchResult[]> {
    try {
      const { data, error } = await this.supabase.client.rpc('ai_search_students', {
        p_query: query
      });
      if (error) throw error;
      return (data || []) as StudentSearchResult[];
    } catch (err) {
      console.error('ai_search_students error:', err);
      return [];
    }
  }

  async querySchoolData(topic: string, params: any = {}): Promise<any> {
    try {
      const { data, error } = await this.supabase.client.rpc('ai_query_school_data', {
        p_topic: topic,
        p_params: params
      });
      if (error) throw error;
      return data || {};
    } catch (err) {
      console.warn(`ai_query_school_data(${topic}) error:`, err);
      return {};
    }
  }

  // -----------------------------------------------------------------
  // DIRECT ACTION EXECUTORS
  // -----------------------------------------------------------------
  async executeAction(proposal: ActionProposal): Promise<{ success: boolean; message: string; data?: any }> {
    switch (proposal.type) {
      case 'ENROLL_STUDENT':
        return this.executeEnrollment(proposal.data);
      case 'MARK_ATTENDANCE':
        return this.executeMarkAttendance(proposal.data);
      case 'POST_HOMEWORK':
        return this.executePostHomework(proposal.data);
      case 'COLLECT_FEE':
        return this.executeCollectFee(proposal.data);
      case 'PUBLISH_NOTICE':
        return this.executePublishNotice(proposal.data);
      default:
        return { success: false, message: 'Unknown action type.' };
    }
  }

  async executeEnrollment(data: any): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const { data: res, error } = await this.supabase.client.rpc('ai_action_enroll_student', { p_payload: data });
      if (error) return { success: false, message: error.message || 'Enrollment failed.' };
      return { success: true, message: res?.message || 'Student enrolled successfully!', data: res };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error executing enrollment.' };
    }
  }

  async executeMarkAttendance(data: any): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const { data: res, error } = await this.supabase.client.rpc('ai_action_mark_attendance', { p_payload: data });
      if (error) return { success: false, message: error.message || 'Failed to record attendance.' };
      return { success: true, message: res?.message || 'Attendance saved successfully!', data: res };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error recording attendance.' };
    }
  }

  async executePostHomework(data: any): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const { data: res, error } = await this.supabase.client.rpc('ai_action_post_homework', { p_payload: data });
      if (error) return { success: false, message: error.message || 'Failed to post homework.' };
      return { success: true, message: res?.message || 'Homework published successfully!', data: res };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error posting homework.' };
    }
  }

  async executeCollectFee(data: any): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const { data: res, error } = await this.supabase.client.rpc('ai_action_collect_fee', { p_payload: data });
      if (error) return { success: false, message: error.message || 'Failed to record fee payment.' };
      return { success: true, message: res?.message || 'Payment recorded successfully!', data: res };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error recording payment.' };
    }
  }

  async executePublishNotice(data: any): Promise<{ success: boolean; message: string; data?: any }> {
    try {
      const { data: res, error } = await this.supabase.client.rpc('ai_action_publish_notice', { p_payload: data });
      if (error) return { success: false, message: error.message || 'Failed to publish notice.' };
      return { success: true, message: res?.message || 'Notice published successfully!', data: res };
    } catch (err: any) {
      return { success: false, message: err.message || 'Error publishing notice.' };
    }
  }

  // -----------------------------------------------------------------
  // MAIN AI REASONING PIPELINE (GEMINI 3.8 FLASH WITH ROLE-BASED TOOLS)
  // -----------------------------------------------------------------
  async processUserMessage(prompt: string, history: Array<{ sender: 'USER' | 'BOT'; text: string }>): Promise<AiResponse> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return {
        type: 'NEEDS_API_KEY',
        text: `To enable autonomous AI actions (like enrolling students, marking attendance, or querying campus data), connect your Google Gemini API Key. Google AI Studio gives 1,500 tasks per day for 100% free!`
      };
    }

    const schoolContext = await this.getSchoolContext();
    const activeClassesText = (schoolContext?.classes || [])
      .map((c: any) => `${c.name} (Sections: ${(c.sections || []).map((s: any) => s.name).join(', ') || 'A'})`)
      .join('; ');

    const currentUser = this.auth.currentUser();
    const userName = currentUser?.firstName || 'there';
    const userRole = (currentUser?.role || this.auth.userRole() || 'STAFF').toUpperCase();

    const isAdmin = this.auth.isAdmin();
    const isFeeManager = this.auth.isFeeManager();
    const isTeacher = this.auth.isTeacher();
    const isParent = this.auth.isParent();

    const q = prompt.toLowerCase();

    // Guardrail: Intercept Forbidden Actions by Role
    if (isFeeManager && /\b(enroll|admit student|new admission)\b/i.test(q)) {
      return {
        type: 'TEXT',
        text: `⚠️ **Access Restricted for Fee Manager:**\nStudent enrollment and admissions are restricted to School Administrators. As Fee Manager, your account has access to fee records, collections, and invoicing.`
      };
    }

    if (isTeacher && !isAdmin && /\b(fee|fees|revenue|collection|collected|defaulter|defaulters)\b/i.test(q)) {
      return {
        type: 'TEXT',
        text: `⚠️ **Access Restricted:**\nSchool fee collections and financial records are confidential to School Administrators and Fee Managers. Your faculty account has full access to attendance, homework, exams, and classroom rosters.`
      };
    }

    // Dynamic Tool Declarations Scoped to Role
    const functionDeclarations: any[] = [];

    // 1. Enroll Student (Admin Only)
    if (isAdmin) {
      functionDeclarations.push({
        name: 'enroll_student',
        description: 'Enroll a new student into a class with guardian details',
        parameters: {
          type: 'OBJECT',
          properties: {
            firstName: { type: 'STRING', description: 'First name of student' },
            lastName: { type: 'STRING', description: 'Last name / surname' },
            className: { type: 'STRING', description: 'Class e.g. 10, Class 8, 9th' },
            sectionName: { type: 'STRING', description: 'Section e.g. A, B' },
            gender: { type: 'STRING', enum: ['MALE', 'FEMALE', 'OTHER'], description: 'Gender' },
            dateOfBirth: { type: 'STRING', description: 'Date of birth YYYY-MM-DD' },
            guardianName: { type: 'STRING', description: 'Parent / guardian name' },
            guardianPhone: { type: 'STRING', description: 'Guardian phone number' }
          },
          required: ['firstName', 'className']
        }
      });
    }

    // 2. Mark Attendance (Faculty & Admin)
    if (isAdmin || isTeacher) {
      functionDeclarations.push({
        name: 'mark_attendance',
        description: 'Record daily class attendance by specifying class, section, date, and absent roll numbers or students',
        parameters: {
          type: 'OBJECT',
          properties: {
            className: { type: 'STRING', description: 'Class name e.g. 10, 8th' },
            sectionName: { type: 'STRING', description: 'Section name e.g. A, B' },
            date: { type: 'STRING', description: 'Attendance date YYYY-MM-DD (defaults to today)' },
            absentRolls: { type: 'STRING', description: 'Comma separated list of absent roll numbers e.g. "4, 12, 18"' }
          },
          required: ['className']
        }
      });
    }

    // 3. Post Homework (Faculty & Admin)
    if (isAdmin || isTeacher) {
      functionDeclarations.push({
        name: 'post_homework',
        description: 'Create and assign a new homework task for a class section',
        parameters: {
          type: 'OBJECT',
          properties: {
            className: { type: 'STRING', description: 'Class name' },
            sectionName: { type: 'STRING', description: 'Section name (defaults to A)' },
            subjectName: { type: 'STRING', description: 'Subject name e.g. Mathematics, English, Science' },
            title: { type: 'STRING', description: 'Homework title or brief' },
            description: { type: 'STRING', description: 'Detailed homework instructions or exercise questions' },
            dueDate: { type: 'STRING', description: 'Due date YYYY-MM-DD' }
          },
          required: ['className', 'title']
        }
      });
    }

    // 4. Collect Fee Payment (Fee Manager & Admin)
    if (isAdmin || isFeeManager) {
      functionDeclarations.push({
        name: 'collect_fee',
        description: 'Record a student fee payment or dues settlement',
        parameters: {
          type: 'OBJECT',
          properties: {
            studentQuery: { type: 'STRING', description: 'Student name, roll number, or admission number' },
            amount: { type: 'NUMBER', description: 'Payment amount collected in INR' },
            paymentMethod: { type: 'STRING', enum: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE'], description: 'Payment mode' },
            remarks: { type: 'STRING', description: 'Optional payment notes or transaction reference' }
          },
          required: ['studentQuery', 'amount']
        }
      });
    }

    // 5. Publish Notice (Faculty & Admin)
    if (isAdmin || isTeacher) {
      functionDeclarations.push({
        name: 'publish_notice',
        description: 'Publish a campus announcement, notice, or circular',
        parameters: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING', description: 'Notice headline' },
            content: { type: 'STRING', description: 'Detailed notice text' },
            targetAudience: { type: 'STRING', enum: ['ALL', 'PARENTS', 'TEACHERS', 'STUDENTS'], description: 'Target recipients' }
          },
          required: ['title', 'content']
        }
      });
    }

    // 6. Search Student (Admin, Fee Manager, Teacher)
    if (isAdmin || isFeeManager || isTeacher) {
      functionDeclarations.push({
        name: 'search_student',
        description: 'Search for active students by name, roll number, or phone number',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Search keyword, student name, or roll number' }
          },
          required: ['query']
        }
      });
    }

    // 7. Query Fees (Admin & Fee Manager = Institutional; Parent = My child)
    if (isAdmin || isFeeManager) {
      functionDeclarations.push({
        name: 'query_fees',
        description: 'Get live fee summary, total collected, outstanding dues, unpaid invoices count, and top fee defaulters list in the school',
        parameters: {
          type: 'OBJECT',
          properties: {
            status: { type: 'STRING', enum: ['UNPAID', 'OVERDUE', 'PAID', 'ALL'] },
            className: { type: 'STRING' }
          }
        }
      });
    } else if (isParent) {
      functionDeclarations.push({
        name: 'query_fees',
        description: "Get fee status, pending dues, and invoices for the logged-in parent's enrolled children",
        parameters: { type: 'OBJECT', properties: {} }
      });
    }

    // 8. Query Attendance (Faculty, Admin, Parent)
    if (isAdmin || isTeacher) {
      functionDeclarations.push({
        name: 'query_attendance',
        description: 'Get live attendance statistics (total marked, present, absent, percentage, class breakdown)',
        parameters: {
          type: 'OBJECT',
          properties: {
            date: { type: 'STRING', description: 'Date YYYY-MM-DD' },
            className: { type: 'STRING' }
          }
        }
      });
    } else if (isParent) {
      functionDeclarations.push({
        name: 'query_attendance',
        description: "Get attendance status and history for the parent's children",
        parameters: { type: 'OBJECT', properties: { date: { type: 'STRING' } } }
      });
    }

    // 9. Query Campus Overview
    if (isAdmin || isFeeManager || isTeacher) {
      functionDeclarations.push({
        name: 'query_campus_overview',
        description: 'Get campus overview metrics scoped to current role',
        parameters: { type: 'OBJECT', properties: {} }
      });
    }

    // 10. Query Notices & Complaints
    functionDeclarations.push({
      name: 'query_notices',
      description: 'Get recent school notices and circulars',
      parameters: { type: 'OBJECT', properties: {} }
    });

    if (isAdmin || isTeacher || isParent) {
      functionDeclarations.push({
        name: 'query_complaints',
        description: 'Get grievance tickets and complaint status summary',
        parameters: { type: 'OBJECT', properties: {} }
      });
    }

    const tools = [{ functionDeclarations }];

    const systemInstruction = `You are "Sense", the intelligent, friendly, autonomous AI Copilot inside SchoolSense.
You act STRICTLY according to the permissions and identity of the currently logged-in user.

LOGGED-IN USER:
- Name: "${userName}"
- Role: "${userRole}"
- Admin: ${isAdmin} | Fee Manager: ${isFeeManager} | Teacher: ${isTeacher} | Parent: ${isParent}

ACTIVE SCHOOL CONTEXT:
- School: ${schoolContext?.school_name || 'Current Campus'}
- Active Classes: ${activeClassesText || 'Classes 1 through 12'}
- Academic Session: ${schoolContext?.academic_year?.name || 'Current Session'}

CRITICAL ACTION & QUERY RULES:
1. STRICT ROLE PERMISSIONS:
   You mirror the logged-in user's role 100%. If they ask for actions outside their scope (e.g. Teacher asking for fee revenue, Fee Manager asking to enroll a student), explain politely that their role does not have permission.
2. LIVE DATABASE EXECUTION (NO MANUAL INSTRUCTIONS):
   When the user asks to perform an action or query data they HAVE access to:
   - "Mark attendance for Class 10-A, Roll 4 and 12 absent" -> CALL "mark_attendance" tool.
   - "Post Math homework for 9-A due Monday" -> CALL "post_homework" tool.
   - "Record fee payment of ₹10,000 for Rahul Roll 3" -> CALL "collect_fee" tool.
   - "Publish notice about winter vacation" -> CALL "publish_notice" tool.
   - "Who has outstanding fees?" -> CALL "query_fees" tool.
   - "Today attendance" -> CALL "query_attendance" tool.
   - "Enroll student Rahul Sharma in 10-A" -> CALL "enroll_student" tool.
   DO NOT reply with manual click directions like "Go to Fee Management" or "Click on Attendance". Call the tool!
3. Keep replies friendly, concise, with bold numbers (formatted in INR ₹) and clean bullet points.`;

    const contents: any[] = [];
    const recentHistory = history.slice(-6);
    for (const h of recentHistory) {
      contents.push({
        role: h.sender === 'USER' ? 'user' : 'model',
        parts: [{ text: h.text }]
      });
    }
    contents.push({ role: 'user', parts: [{ text: prompt }] });

    const model = (environment as any).geminiModel || 'gemini-2.5-flash';
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    try {
      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents,
          tools,
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { temperature: 0.1, maxOutputTokens: 800 }
        })
      });

      if (!res.ok) {
        if (res.status === 404 && model !== 'gemini-2.0-flash') {
          return this.retryWithModel('gemini-2.0-flash', apiKey, contents, tools, systemInstruction, q, isAdmin, isFeeManager);
        }
        const errJson = await res.json().catch(() => ({}));
        return {
          type: 'TEXT',
          text: `Sense encountered an issue contacting the AI engine: ${errJson?.error?.message || res.statusText}`
        };
      }

      const resData = await res.json();
      return await this.handleGeminiResponse(resData, apiUrl, apiKey, contents, systemInstruction, q, isAdmin, isFeeManager);
    } catch (err: any) {
      console.error('AI assistant processing error:', err);
      return {
        type: 'TEXT',
        text: `Sense could not complete your request: ${err.message || 'Network error'}`
      };
    }
  }

  private async retryWithModel(
    fallbackModel: string,
    apiKey: string,
    contents: any[],
    tools: any[],
    systemInstruction: string,
    q: string,
    isAdmin: boolean,
    isFeeManager: boolean
  ): Promise<AiResponse> {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${fallbackModel}:generateContent?key=${apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents,
          tools,
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { temperature: 0.1, maxOutputTokens: 800 }
        })
      });
      if (!res.ok) {
        return { type: 'TEXT', text: 'Sense could not connect to Gemini API. Please check your API key.' };
      }
      const data = await res.json();
      return await this.handleGeminiResponse(data, url, apiKey, contents, systemInstruction, q, isAdmin, isFeeManager);
    } catch {
      return { type: 'TEXT', text: 'Sense could not process your request. Please try again.' };
    }
  }

  private async handleGeminiResponse(
    resData: any,
    apiUrl: string,
    apiKey: string,
    contents: any[],
    systemInstruction: string,
    q: string,
    isAdmin: boolean,
    isFeeManager: boolean
  ): Promise<AiResponse> {
    const candidate = resData.candidates?.[0];
    const parts = candidate?.content?.parts || [];
      const fnCall = parts.find((p: any) => p.functionCall)?.functionCall;
      const textPart = parts.find((p: any) => p.text)?.text;

      if (fnCall) {
        const args = fnCall.args || {};

        // 1. Enroll Student Proposal
        if (fnCall.name === 'enroll_student') {
          const fullName = `${args.firstName || ''} ${args.lastName || ''}`.trim();
          const targetClass = `${args.className || ''}${args.sectionName ? ' - ' + args.sectionName : ''}`;
          return {
            type: 'PROPOSAL',
            proposal: {
              type: 'ENROLL_STUDENT',
              title: `Enroll ${fullName}`,
              data: {
                firstName: args.firstName,
                lastName: args.lastName || '',
                className: args.className,
                sectionName: args.sectionName || 'A',
                gender: args.gender || 'MALE',
                dateOfBirth: args.dateOfBirth || '',
                guardianName: args.guardianName || '',
                guardianPhone: args.guardianPhone || '',
                relationship: 'FATHER'
              },
              previewText: `I have prepared the student enrollment for **${fullName}** in **${targetClass}**.\n\nPlease review and click **Confirm & Enroll** to add to the school roster:`
            }
          };
        }

        // 2. Mark Attendance Proposal
        if (fnCall.name === 'mark_attendance') {
          const targetClass = `${args.className || ''}${args.sectionName ? ' - ' + args.sectionName : ''}`;
          const dateStr = args.date || 'Today';
          const absentRolls = args.absentRolls || 'None';
          return {
            type: 'PROPOSAL',
            proposal: {
              type: 'MARK_ATTENDANCE',
              title: `Mark Attendance for ${targetClass}`,
              data: {
                className: args.className,
                sectionName: args.sectionName || 'A',
                date: args.date || new Date().toISOString().split('T')[0],
                absentRolls: args.absentRolls || ''
              },
              previewText: `Ready to record attendance for **${targetClass}** on **${dateStr}**.\n\n• **Status:** All students marked PRESENT except Roll: **${absentRolls}**.\n\nClick **Confirm & Save Attendance** to commit to the official register:`
            }
          };
        }

        // 3. Post Homework Proposal
        if (fnCall.name === 'post_homework') {
          const targetClass = `${args.className || ''}${args.sectionName ? ' - ' + args.sectionName : ''}`;
          const subject = args.subjectName || 'General';
          return {
            type: 'PROPOSAL',
            proposal: {
              type: 'POST_HOMEWORK',
              title: `Post ${subject} Homework (${targetClass})`,
              data: {
                className: args.className,
                sectionName: args.sectionName || 'A',
                subjectName: subject,
                title: args.title,
                description: args.description || args.title,
                dueDate: args.dueDate || new Date(Date.now() + 86400000).toISOString().split('T')[0]
              },
              previewText: `Ready to publish **${subject}** homework for **${targetClass}**:\n\n• **Title:** ${args.title}\n• **Due Date:** ${args.dueDate || 'Tomorrow'}\n\nClick **Confirm & Publish Homework**:`
            }
          };
        }

        // 4. Collect Fee Proposal
        if (fnCall.name === 'collect_fee') {
          return {
            type: 'PROPOSAL',
            proposal: {
              type: 'COLLECT_FEE',
              title: `Record Fee Payment: ₹${args.amount}`,
              data: {
                studentQuery: args.studentQuery,
                amount: args.amount,
                paymentMethod: args.paymentMethod || 'CASH',
                remarks: args.remarks || 'Collected via Sense Copilot'
              },
              previewText: `Ready to record fee payment of **₹${args.amount}** for student **${args.studentQuery}** via **${args.paymentMethod || 'CASH'}**.\n\nClick **Confirm & Record Fee** to update invoice:`
            }
          };
        }

        // 5. Publish Notice Proposal
        if (fnCall.name === 'publish_notice') {
          return {
            type: 'PROPOSAL',
            proposal: {
              type: 'PUBLISH_NOTICE',
              title: `Publish Notice: "${args.title}"`,
              data: {
                title: args.title,
                content: args.content,
                targetAudience: args.targetAudience || 'ALL'
              },
              previewText: `Ready to broadcast school circular:\n\n• **Headline:** ${args.title}\n• **Audience:** ${args.targetAudience || 'ALL'}\n• **Content:** ${args.content}\n\nClick **Confirm & Broadcast Notice**:`
            }
          };
        }

        // 6. Search Student
        if (fnCall.name === 'search_student') {
          const results = await this.searchStudents(args.query || '');
          return {
            type: 'SEARCH_RESULTS',
            text: results.length > 0
              ? `Found ${results.length} student${results.length > 1 ? 's' : ''} matching "${args.query}":`
              : `No active students found matching "${args.query}" in this school.`,
            searchResults: results
          };
        }

        // 7. Query Fees
        if (fnCall.name === 'query_fees') {
          const feeData = await this.querySchoolData('FEES', args);
          if (feeData?.denied) return { type: 'TEXT', text: `⚠️ ${feeData.error}` };
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE FEE DATABASE RESULT: ${JSON.stringify(feeData)}`);
          return { type: 'TEXT', text: synthesized };
        }

        // 8. Query Attendance
        if (fnCall.name === 'query_attendance') {
          const attData = await this.querySchoolData('ATTENDANCE', args);
          if (attData?.denied) return { type: 'TEXT', text: `⚠️ ${attData.error}` };
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE ATTENDANCE DATABASE RESULT: ${JSON.stringify(attData)}`);
          return { type: 'TEXT', text: synthesized };
        }

        // 9. Query Campus Overview
        if (fnCall.name === 'query_campus_overview') {
          const overviewData = await this.querySchoolData('OVERVIEW');
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE CAMPUS METRICS RESULT: ${JSON.stringify(overviewData)}`);
          return { type: 'TEXT', text: synthesized };
        }

        // 10. Query Notices & Complaints
        if (fnCall.name === 'query_notices') {
          const noticeData = await this.querySchoolData('NOTICES');
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE NOTICES RESULT: ${JSON.stringify(noticeData)}`);
          return { type: 'TEXT', text: synthesized };
        }

        if (fnCall.name === 'query_complaints') {
          const compData = await this.querySchoolData('COMPLAINTS');
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE COMPLAINTS RESULT: ${JSON.stringify(compData)}`);
          return { type: 'TEXT', text: synthesized };
        }
      }

      // Safety Net for Fees & Attendance queries if Gemini didn't invoke tool
      if (/\b(fee|fees|unpaid|defaulter|defaulters|dues)\b/i.test(q) && (isAdmin || isFeeManager) && textPart?.includes('Go to')) {
        const feeData = await this.querySchoolData('FEES');
        if (feeData && !feeData.denied) {
          const synthesized = await this.synthesizeWithData(apiUrl, apiKey, contents, systemInstruction, `LIVE FEE DATABASE RESULT: ${JSON.stringify(feeData)}`);
          return { type: 'TEXT', text: synthesized };
        }
      }

      return {
        type: 'TEXT',
        text: textPart || "I'm here to help! Tell me what you'd like to do."
      };
  }

  private async synthesizeWithData(apiUrl: string, apiKey: string, previousContents: any[], systemInstruction: string, dataPrompt: string): Promise<string> {
    try {
      const followUpContents = [
        ...previousContents,
        {
          role: 'user',
          parts: [{ text: `[DATABASE QUERY COMPLETED] ${dataPrompt}\n\nPresent this real live data to the user in a friendly, conversational reply. Use clear bold numbers (₹ formatted with Indian commas, e.g. ₹2,17,160) and concise bullet points. Mention relevant student names or classes if present in the data. Never say you don't have access to data.` }]
        }
      ];

      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: followUpContents,
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { temperature: 0.1, maxOutputTokens: 800 }
        })
      });

      if (res.ok) {
        const data = await res.json();
        return data.candidates?.[0]?.content?.parts?.[0]?.text || 'Data retrieved successfully.';
      }
    } catch (e) {
      console.warn('Synthesis error:', e);
    }
    return 'Here is the current school data:\n' + dataPrompt;
  }
}
