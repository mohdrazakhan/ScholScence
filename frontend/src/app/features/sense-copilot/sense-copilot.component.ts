import { Component, OnInit, inject, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { AiAssistantService, ActionProposal, SharedChatMessage, StudentSearchResult } from '../../core/services/ai-assistant.service';
import { environment } from '../../../environments/environment';

@Component({
  selector: 'app-sense-copilot',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="h-[calc(100vh-4rem)] flex bg-[#f8fafc] text-slate-800 font-sans overflow-hidden">

      <!-- LEFT SIDEBAR: ChatGPT / Gemini Style Conversation History & Role Actions -->
      <aside class="w-72 bg-white border-r border-slate-200/90 flex flex-col shrink-0 transition-all duration-300"
             [ngClass]="isSidebarCollapsed ? '-ml-72' : ''">

        <!-- Sidebar Header: New Chat Button -->
        <div class="p-3.5 border-b border-slate-100 flex items-center gap-2">
          <button type="button"
                  (click)="startNewChat()"
                  class="flex-1 py-2.5 px-3.5 rounded-2xl bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-700 hover:to-indigo-800 text-white text-xs font-black flex items-center justify-center gap-2 shadow-[0_4px_12px_rgba(79,70,229,0.25)] transition-all cursor-pointer active:scale-98">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            <span>New Chat</span>
          </button>

          <button type="button"
                  (click)="toggleSettings()"
                  title="Configure Gemini API Key"
                  class="p-2.5 rounded-2xl bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200/80 transition-colors cursor-pointer">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </button>
        </div>

        <!-- Role Scope Banner -->
        <div class="px-3.5 py-3 bg-gradient-to-br from-indigo-50/60 to-slate-50 border-b border-slate-100">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-black uppercase tracking-wider text-indigo-700">Account Role</span>
            <span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-indigo-100 text-indigo-800">
              {{ userRoleBadge }}
            </span>
          </div>
          <p class="text-[11px] font-medium text-slate-600 mt-1 leading-snug">
            {{ roleDescription }}
          </p>
        </div>

        <!-- Quick Capability Launchers by Role -->
        <div class="p-3 border-b border-slate-100 space-y-1">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 px-2 py-1">Quick Actions</div>
          <button *ngFor="let act of quickActions"
                  type="button"
                  (click)="triggerQuickAction(act.prompt)"
                  class="w-full text-left px-2.5 py-2 rounded-xl hover:bg-indigo-50/70 hover:text-indigo-700 text-xs font-semibold text-slate-700 flex items-center gap-2.5 transition-all cursor-pointer">
            <span class="text-sm shrink-0">{{ act.icon }}</span>
            <span class="truncate">{{ act.label }}</span>
          </button>
        </div>

        <!-- Recent Prompts History -->
        <div class="flex-1 p-3 overflow-y-auto space-y-1">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 px-2 py-1">Recent Topics</div>
          <div *ngIf="recentTopicPills.length === 0" class="px-2 py-2 text-[11px] text-slate-400 italic">
            Your recent queries will appear here.
          </div>
          <button *ngFor="let topic of recentTopicPills"
                  type="button"
                  (click)="triggerQuickAction(topic)"
                  class="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-[11px] font-medium text-slate-600 truncate flex items-center gap-2 transition-colors cursor-pointer">
            <svg class="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
            </svg>
            <span class="truncate">{{ topic }}</span>
          </button>
        </div>

        <!-- Sidebar Footer: Engine Status -->
        <div class="p-3 border-t border-slate-100 bg-slate-50/70 text-[11px] flex items-center justify-between">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="w-2 h-2 rounded-full" [ngClass]="hasGeminiKey ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'"></span>
            <span class="font-bold text-slate-700 truncate">Gemini 3.8 Flash</span>
          </div>
          <button type="button" (click)="toggleSettings()" class="text-indigo-600 font-extrabold hover:underline text-[10px] shrink-0">
            {{ hasGeminiKey ? 'Active' : 'Add Key' }}
          </button>
        </div>
      </aside>

      <!-- MAIN CHAT CANVAS -->
      <main class="flex-1 flex flex-col h-full overflow-hidden bg-white">

        <!-- Top Header Bar -->
        <header class="h-14 px-4 bg-white/95 backdrop-blur-md border-b border-slate-200/90 flex items-center justify-between shrink-0 z-20">
          <div class="flex items-center gap-3">
            <button type="button"
                    (click)="isSidebarCollapsed = !isSidebarCollapsed"
                    class="p-2 rounded-xl hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
                    title="Toggle Sidebar">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>

            <!-- Sense Copilot Branding -->
            <div class="flex items-center gap-2.5">
              <div class="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-indigo-500 text-white flex items-center justify-center font-black text-sm shadow-[0_2px_8px_rgba(79,70,229,0.3)]">
                ✨
              </div>
              <div>
                <div class="flex items-center gap-2">
                  <h1 class="text-sm font-black text-slate-900 tracking-tight">Sense Campus Copilot</h1>
                  <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Live Database
                  </span>
                </div>
                <div class="text-[10px] text-slate-400 font-medium">
                  Acting with verified {{ userRoleBadge }} permissions
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <!-- Return / Exit Full Page Button -->
            <button type="button"
                    (click)="returnToDashboard()"
                    class="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer">
              <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
              <span>Back to Portal</span>
            </button>
          </div>
        </header>

        <!-- Messages Stream -->
        <div #scrollViewport class="flex-1 overflow-y-auto px-4 py-6 scroll-smooth bg-gradient-to-b from-slate-50/50 via-white to-white">
          <div class="max-w-3xl mx-auto space-y-6">

            <!-- Hero Welcome Canvas when only welcome message exists -->
            <div *ngIf="messages.length <= 1" class="text-center py-8 px-4 animate-fadeIn">
              <div class="w-16 h-16 mx-auto mb-3 rounded-3xl bg-indigo-50 border border-indigo-100 text-3xl flex items-center justify-center shadow-[0_8px_20px_rgba(79,70,229,0.12)]">
                🤖
              </div>
              <h2 class="text-lg font-black text-slate-900">What would you like to accomplish today?</h2>
              <p class="text-xs text-slate-500 max-w-md mx-auto mt-1 leading-relaxed">
                Sense can execute live school operations or look up records matching your <strong>{{ userRoleBadge }}</strong> role.
              </p>

              <!-- Role-Tailored Starter Cards Grid -->
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl mx-auto mt-6 text-left">
                <button *ngFor="let starter of starterCards"
                        type="button"
                        (click)="triggerQuickAction(starter.prompt)"
                        class="p-3.5 rounded-2xl bg-white border border-slate-200/90 hover:border-indigo-300 hover:shadow-md transition-all cursor-pointer group">
                  <div class="flex items-center gap-2.5">
                    <span class="text-xl p-2 rounded-xl bg-indigo-50 group-hover:bg-indigo-100 transition-colors">{{ starter.icon }}</span>
                    <div class="min-w-0">
                      <div class="text-xs font-black text-slate-800 group-hover:text-indigo-600 transition-colors">{{ starter.title }}</div>
                      <div class="text-[11px] text-slate-500 truncate">{{ starter.subtitle }}</div>
                    </div>
                  </div>
                </button>
              </div>
            </div>

            <!-- Messages Stream -->
            <div *ngFor="let msg of messages; let idx = index"
                 class="flex gap-3 animate-fadeIn"
                 [ngClass]="msg.sender === 'USER' ? 'justify-end' : 'justify-start'">

              <!-- Sense Bot Avatar -->
              <div *ngIf="msg.sender === 'BOT'" class="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-indigo-500 text-white flex items-center justify-center text-xs font-black shrink-0 shadow-xs mt-1">
                S
              </div>

              <!-- Message Bubble -->
              <div class="max-w-[85%] sm:max-w-[75%] p-4 rounded-3xl leading-relaxed transition-all shadow-xs"
                   [ngClass]="{
                     'bg-gradient-to-br from-indigo-600 to-indigo-700 text-white rounded-tr-xs shadow-[0_4px_14px_rgba(79,70,229,0.25)]': msg.sender === 'USER',
                     'bg-white text-slate-800 border border-slate-200/90 rounded-tl-xs shadow-[0_4px_16px_rgba(15,23,42,0.04)]': msg.sender === 'BOT' && msg.status !== 'DENIED',
                     'bg-rose-50 text-rose-950 border border-rose-200 rounded-tl-xs': msg.sender === 'BOT' && msg.status === 'DENIED'
                   }">

                <div *ngIf="msg.sender === 'BOT' && msg.status === 'DENIED'" class="mb-2 flex items-center gap-1.5">
                  <span class="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-rose-100 text-rose-800">
                    Access Denied
                  </span>
                </div>

                <p class="whitespace-pre-line text-xs font-medium leading-relaxed">{{ msg.text }}</p>

                <!-- DYNAMIC ACTION PROPOSAL CARDS -->
                <div *ngIf="msg.proposal && msg.status === 'PROPOSAL'"
                     class="mt-3.5 p-4 rounded-2xl bg-gradient-to-br from-indigo-50/70 via-white to-sky-50/40 border border-indigo-200/90 space-y-3 shadow-xs">
                  <div class="flex items-center justify-between border-b border-indigo-100 pb-2">
                    <div class="flex items-center gap-1.5">
                      <span class="w-2 h-2 rounded-full bg-indigo-600 animate-ping"></span>
                      <span class="text-[10px] font-black text-indigo-950 uppercase tracking-wider">
                        Action Confirmation Needed
                      </span>
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-[9px] font-black bg-indigo-100 text-indigo-700">
                      {{ msg.proposal.type }}
                    </span>
                  </div>

                  <!-- Proposal Details -->
                  <div class="text-[11px] text-slate-700 space-y-1 bg-white/80 p-3 rounded-xl border border-slate-200/70">
                    <div class="font-extrabold text-slate-900">{{ msg.proposal.title }}</div>
                    <div *ngIf="msg.proposal.data.className" class="text-indigo-700 font-semibold">
                      Class: {{ msg.proposal.data.className }} <span *ngIf="msg.proposal.data.sectionName">- {{ msg.proposal.data.sectionName }}</span>
                    </div>
                    <div *ngIf="msg.proposal.data.dueDate" class="text-slate-600">
                      Due Date: {{ msg.proposal.data.dueDate }}
                    </div>
                    <div *ngIf="msg.proposal.data.amount" class="text-emerald-700 font-bold">
                      Payment: ₹{{ msg.proposal.data.amount }} via {{ msg.proposal.data.paymentMethod }}
                    </div>
                  </div>

                  <!-- Confirm & Cancel Buttons -->
                  <div class="pt-2 border-t border-indigo-100 flex items-center gap-2">
                    <button type="button"
                            (click)="executeProposal(msg)"
                            [disabled]="isExecuting"
                            class="flex-1 py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 text-white text-xs font-black shadow-xs transition-all cursor-pointer flex items-center justify-center gap-1.5">
                      <span *ngIf="!isExecuting">✓ Confirm & Execute Task</span>
                      <span *ngIf="isExecuting" class="inline-flex items-center gap-1.5">
                        <span class="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                        Executing...
                      </span>
                    </button>
                    <button type="button"
                            (click)="cancelProposal(msg)"
                            [disabled]="isExecuting"
                            class="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold transition-all cursor-pointer">
                      Cancel
                    </button>
                  </div>
                </div>

                <!-- ACTION SUCCESS BADGE -->
                <div *ngIf="msg.actionResult && msg.status === 'SUCCESS'"
                     class="mt-3.5 p-3.5 rounded-2xl bg-gradient-to-br from-emerald-50 via-white to-teal-50 border border-emerald-200 space-y-2">
                  <div class="flex items-center gap-2">
                    <div class="w-5 h-5 rounded-full bg-emerald-500 text-white flex items-center justify-center text-[10px] font-black">
                      ✓
                    </div>
                    <span class="text-xs font-black text-emerald-900">Task Successfully Executed</span>
                  </div>
                  <p class="text-[11px] text-slate-700 font-medium">{{ msg.actionResult.message }}</p>
                </div>

                <!-- STUDENT SEARCH RESULTS -->
                <div *ngIf="msg.searchResults && msg.searchResults.length > 0" class="mt-3.5 space-y-2">
                  <div *ngFor="let s of msg.searchResults"
                       class="p-2.5 rounded-xl bg-white border border-slate-200/90 shadow-2xs hover:border-indigo-300 transition-all flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-black text-xs text-slate-800 truncate">{{ s.studentName }}</div>
                      <div class="text-[10px] text-slate-500">
                        {{ s.className }} - {{ s.sectionName }} • Roll: {{ s.rollNumber }} • Adm: {{ s.admissionNumber }}
                      </div>
                    </div>
                    <button type="button"
                            (click)="viewStudent(s)"
                            class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-extrabold text-[10px] transition-colors shrink-0 cursor-pointer">
                      View
                    </button>
                  </div>
                </div>

                <!-- API Key Required Banner -->
                <div *ngIf="msg.needsApiKey" class="mt-3 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
                  <div class="font-bold flex items-center gap-1.5">⚡ Google Gemini API Key Required</div>
                  <p class="text-[11px] leading-relaxed">
                    Google AI Studio offers 1,500 daily requests for 100% free with no credit card required.
                  </p>
                  <button type="button"
                          (click)="toggleSettings()"
                          class="w-full py-1.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[11px] cursor-pointer">
                    Configure Gemini API Key Now
                  </button>
                </div>

                <div class="mt-1 text-[9px] text-slate-400 text-right">{{ msg.timestamp }}</div>
              </div>

              <!-- User Avatar -->
              <div *ngIf="msg.sender === 'USER'" class="w-8 h-8 rounded-xl bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-black shrink-0 mt-1">
                You
              </div>
            </div>

            <!-- WhatsApp / Gemini Style Typing Indicator Bubble -->
            <div *ngIf="isThinking" class="flex items-start gap-3 animate-fadeIn">
              <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center text-xs font-black shrink-0">
                S
              </div>
              <div class="px-4 py-3 rounded-2xl bg-white border border-slate-200/90 shadow-xs flex items-center gap-2">
                <div class="flex items-center gap-1">
                  <span class="w-2 h-2 rounded-full bg-indigo-600 animate-bounce" style="animation-duration: 0.8s;"></span>
                  <span class="w-2 h-2 rounded-full bg-indigo-500 animate-bounce" style="animation-duration: 0.8s; animation-delay: 0.2s;"></span>
                  <span class="w-2 h-2 rounded-full bg-indigo-400 animate-bounce" style="animation-duration: 0.8s; animation-delay: 0.4s;"></span>
                </div>
                <span class="text-xs text-slate-400 italic">Sense is thinking & querying database...</span>
              </div>
            </div>

          </div>
        </div>

        <!-- Floating Bottom Prompt Bar -->
        <footer class="p-4 bg-white border-t border-slate-200/90 shrink-0">
          <div class="max-w-3xl mx-auto space-y-2.5">

            <!-- Suggested Quick Chips -->
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              <button *ngFor="let chip of promptChips"
                      type="button"
                      (click)="triggerQuickAction(chip)"
                      [disabled]="isThinking"
                      class="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 text-slate-600 border border-slate-200 text-[10px] font-bold whitespace-nowrap transition-all cursor-pointer shrink-0">
                {{ chip }}
              </button>
            </div>

            <!-- Input Box -->
            <form (ngSubmit)="sendPrompt()" class="relative flex items-center gap-2">
              <textarea [(ngModel)]="currentPrompt"
                        name="copilotInput"
                        (keydown.enter)="onEnterKey($event)"
                        [disabled]="isThinking"
                        placeholder="Ask Sense to mark attendance, post homework, collect fee, search students, or query data..."
                        rows="1"
                        class="flex-1 py-3 px-4 bg-slate-50 border border-slate-200/90 rounded-2xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-indigo-500 shadow-inner resize-none min-h-[46px] max-h-32 leading-relaxed"></textarea>

              <button type="submit"
                      [disabled]="!currentPrompt.trim() || isThinking"
                      class="w-11 h-11 rounded-2xl bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-700 hover:to-indigo-800 disabled:opacity-40 text-white flex items-center justify-center shadow-[0_4px_12px_rgba(79,70,229,0.25)] transition-all cursor-pointer shrink-0">
                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M14 5l7 7m0 0l-7 7m7-7H3" />
                </svg>
              </button>
            </form>

            <div class="text-[10px] text-center text-slate-400">
              Sense AI executes verified actions on SchoolSense. Shift + Enter for new line.
            </div>
          </div>
        </footer>

      </main>

      <!-- SETTINGS MODAL (API Key Configuration) -->
      <div *ngIf="showSettingsModal"
           class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-fadeIn">
        <div class="bg-white rounded-3xl border border-slate-200 p-5 max-w-md w-full shadow-2xl space-y-4">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-slate-900">Sense AI Configuration</h3>
            <button type="button" (click)="showSettingsModal = false" class="text-slate-400 hover:text-slate-600 font-bold">✕</button>
          </div>

          <div class="space-y-1.5">
            <label class="text-xs font-bold text-slate-700">Google Gemini API Key</label>
            <input type="password"
                   [(ngModel)]="tempApiKey"
                   placeholder="Paste Gemini API key here..."
                   class="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono focus:bg-white focus:outline-none focus:border-indigo-500" />
            <div class="p-2.5 rounded-xl bg-indigo-50 text-[10px] text-indigo-900">
              💡 100% Free: Get your key from <a href="https://aistudio.google.com/app/apikey" target="_blank" class="underline font-black text-indigo-700">Google AI Studio</a>. Free tier includes 1,500 operations daily!
            </div>
          </div>

          <div *ngIf="testMessage"
               class="p-2.5 rounded-xl text-xs font-semibold"
               [ngClass]="testStatus === 'SUCCESS' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'">
            {{ testMessage }}
          </div>

          <div class="flex items-center gap-2 pt-2 border-t border-slate-100">
            <button type="button"
                    (click)="saveApiKey()"
                    [disabled]="isTesting || !tempApiKey.trim()"
                    class="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold">
              {{ isTesting ? 'Connecting...' : 'Save & Connect' }}
            </button>
            <button type="button" (click)="showSettingsModal = false" class="py-2 px-3 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">
              Close
            </button>
          </div>
        </div>
      </div>

    </div>
  `,
  styles: [`
    .no-scrollbar::-webkit-scrollbar { display: none; }
    .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
  `]
})
export class SenseCopilotComponent implements OnInit {
  private ai = inject(AiAssistantService);
  private auth = inject(AuthService);
  private router = inject(Router);

  @ViewChild('scrollViewport') private scrollViewport?: ElementRef;

  isSidebarCollapsed = false;
  showSettingsModal = false;
  isThinking = false;
  isExecuting = false;
  currentPrompt = '';

  tempApiKey = '';
  testStatus = 'IDLE';
  testMessage = '';
  isTesting = false;

  recentTopicPills: string[] = [
    'Who has outstanding fees?',
    'Mark attendance Class 10-A',
    'Post Math homework',
    'Campus overview metrics'
  ];

  get messages(): SharedChatMessage[] {
    return this.ai.messages();
  }

  get hasGeminiKey(): boolean {
    return this.ai.hasApiKey();
  }

  get userRoleBadge(): string {
    const user = this.auth.currentUser();
    if (!user) return 'Staff';
    if (this.auth.isAdmin()) return 'School Administrator';
    if (this.auth.isFeeManager()) return 'Fee Manager';
    if (this.auth.isClassTeacher()) return 'Class Teacher';
    if (this.auth.isTeacher()) return 'Subject Teacher';
    if (this.auth.isParent()) return 'Parent / Guardian';
    return user.roleName || user.role || 'Faculty';
  }

  get roleDescription(): string {
    if (this.auth.isAdmin()) return 'Full institutional authority: admissions, fee ledgers, staff, and campus metrics.';
    if (this.auth.isFeeManager()) return 'Fee desk authority: invoices, dues, fee receipts, and collections.';
    if (this.auth.isTeacher()) return 'Faculty authority: attendance marking, homework assignment, marks, and rosters.';
    if (this.auth.isParent()) return 'Parent portal: scoped strictly to your enrolled children.';
    return 'Campus operations assistant.';
  }

  get quickActions(): Array<{ icon: string; label: string; prompt: string }> {
    if (this.auth.isAdmin()) {
      return [
        { icon: '🎓', label: 'Enroll New Student', prompt: 'Enroll student Rahul Sharma in Class 10-A, father Manoj Sharma 9876543210' },
        { icon: '💰', label: 'Outstanding Fees', prompt: 'Who has outstanding fees and top fee defaulters?' },
        { icon: '📋', label: 'Today Attendance', prompt: 'What is today campus attendance percentage and class breakdown?' },
        { icon: '📢', label: 'Broadcast Notice', prompt: 'Publish notice: Winter vacation begins from 25th December for all students' }
      ];
    }
    if (this.auth.isFeeManager()) {
      return [
        { icon: '💰', label: 'Who Has Pending Fees?', prompt: 'Show me total pending fee dues and top defaulters' },
        { icon: '💳', label: 'Record Fee Payment', prompt: 'Record fee payment of ₹10,000 for student Aryan Roll 5 via UPI' },
        { icon: '📊', label: 'Today Fee Collections', prompt: 'What are the fee collection totals for this academic session?' },
        { icon: '🔍', label: 'Lookup Student Fees', prompt: 'Search student fee status for Rahul' }
      ];
    }
    if (this.auth.isTeacher()) {
      return [
        { icon: '📋', label: 'Mark Class Attendance', prompt: 'Mark attendance for Class 10-A today: all present except Roll 4 and Roll 12' },
        { icon: '📝', label: 'Post Homework', prompt: 'Post Mathematics homework for Class 9-A due on Monday: Solve Exercise 4.2' },
        { icon: '🔍', label: 'Search Student', prompt: 'Search student Priya in Class 8' },
        { icon: '📢', label: 'Class Announcement', prompt: 'Publish notice for Class 10: Revision test scheduled on Friday' }
      ];
    }
    if (this.auth.isParent()) {
      return [
        { icon: '📋', label: 'My Child Attendance', prompt: 'Check attendance record for my child this month' },
        { icon: '💳', label: 'Pending Fee Invoices', prompt: 'Show my outstanding fee dues and invoices' },
        { icon: '📝', label: 'Homework Diary', prompt: 'What active homework has been assigned to my child?' },
        { icon: '📢', label: 'School Notices', prompt: 'Show recent campus notices and circulars' }
      ];
    }
    return [
      { icon: '📢', label: 'School Notices', prompt: 'Show recent school notices' },
      { icon: '🔍', label: 'Search Student', prompt: 'Search student' }
    ];
  }

  get starterCards(): Array<{ icon: string; title: string; subtitle: string; prompt: string }> {
    return this.quickActions.slice(0, 4).map(a => ({
      icon: a.icon,
      title: a.label,
      subtitle: a.prompt,
      prompt: a.prompt
    }));
  }

  get promptChips(): string[] {
    if (this.auth.isAdmin()) {
      return ['Who has outstanding fees?', 'Today attendance percentage', 'Enroll student', 'Campus overview metrics'];
    }
    if (this.auth.isFeeManager()) {
      return ['Who has outstanding fees?', 'Top fee defaulters', 'Record ₹5,000 payment', 'Fee collection overview'];
    }
    if (this.auth.isTeacher()) {
      return ['Mark 10-A attendance: all present except Roll 4', 'Post Math homework due Monday', 'Today class attendance', 'Search student Priya'];
    }
    if (this.auth.isParent()) {
      return ['My child attendance today', 'My fee dues and invoices', 'Active homework', 'Recent school notices'];
    }
    return ['School notices', 'Campus overview'];
  }

  ngOnInit(): void {
    if (this.messages.length === 0) {
      this.ai.resetToWelcome();
    }
    this.scrollToBottom();
  }

  startNewChat(): void {
    this.ai.clearChat();
    this.scrollToBottom();
  }

  returnToDashboard(): void {
    this.router.navigate(['/dashboard']);
  }

  toggleSettings(): void {
    this.showSettingsModal = !this.showSettingsModal;
    if (this.showSettingsModal) {
      this.tempApiKey = this.ai.getApiKey();
      this.testStatus = 'IDLE';
      this.testMessage = '';
    }
  }

  async saveApiKey(): Promise<void> {
    const key = this.tempApiKey.trim();
    if (!key) return;

    this.isTesting = true;
    this.testStatus = 'IDLE';
    this.testMessage = 'Verifying with Gemini 3.8 Flash...';

    try {
      const model = (environment as any).geminiModel || 'gemini-3.8-flash';
      let url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
      let res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'Ping' }] }] })
      });

      if (!res.ok && res.status === 404) {
        url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(key)}`;
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Ping' }] }] })
        });
      }

      if (res.ok) {
        this.ai.setApiKey(key);
        this.testStatus = 'SUCCESS';
        this.testMessage = '✓ Connected successfully to Google Gemini!';
        setTimeout(() => {
          this.showSettingsModal = false;
        }, 1000);
      } else {
        const err = await res.json().catch(() => ({}));
        this.testStatus = 'ERROR';
        this.testMessage = `Invalid key: ${err?.error?.message || 'Verification failed'}`;
      }
    } catch (e: any) {
      this.testStatus = 'ERROR';
      this.testMessage = `Network error: ${e.message}`;
    } finally {
      this.isTesting = false;
    }
  }

  triggerQuickAction(promptText: string): void {
    if (this.isThinking) return;
    this.currentPrompt = promptText;
    this.sendPrompt();
  }

  onEnterKey(event: Event): void {
    const ke = event as KeyboardEvent;
    if (!ke.shiftKey) {
      ke.preventDefault();
      this.sendPrompt();
    }
  }

  async sendPrompt(): Promise<void> {
    const raw = this.currentPrompt.trim();
    if (!raw || this.isThinking) return;

    const userMsg: SharedChatMessage = {
      id: 'u-' + Date.now(),
      sender: 'USER',
      text: raw,
      timestamp: this.formatTime()
    };

    const currentList = this.messages;
    this.ai.messages.set([...currentList, userMsg]);
    this.ai.persistMessages();
    this.currentPrompt = '';
    this.isThinking = true;
    this.scrollToBottom();

    // Track in recent topics
    if (!this.recentTopicPills.includes(raw)) {
      this.recentTopicPills = [raw, ...this.recentTopicPills.slice(0, 5)];
    }

    try {
      const response = await this.ai.processUserMessage(raw, this.messages);
      const botMsg: SharedChatMessage = {
        id: 'b-' + Date.now(),
        sender: 'BOT',
        text: response.text || '',
        status: response.proposal ? 'PROPOSAL' : 'INFO',
        proposal: response.proposal,
        searchResults: response.searchResults,
        needsApiKey: response.type === 'NEEDS_API_KEY',
        timestamp: this.formatTime()
      };

      this.ai.messages.set([...this.messages, botMsg]);
      this.ai.persistMessages();
    } catch (err: any) {
      this.ai.messages.set([
        ...this.messages,
        {
          id: 'b-' + Date.now(),
          sender: 'BOT',
          text: `Sense encountered an error: ${err.message || 'Could not complete request'}`,
          status: 'DENIED',
          timestamp: this.formatTime()
        }
      ]);
    } finally {
      this.isThinking = false;
      this.scrollToBottom();
    }
  }

  async executeProposal(msg: SharedChatMessage): Promise<void> {
    if (!msg.proposal || this.isExecuting) return;

    this.isExecuting = true;
    try {
      const res = await this.ai.executeAction(msg.proposal);
      if (res.success) {
        msg.status = 'SUCCESS';
        msg.actionResult = res;

        this.ai.messages.set([
          ...this.messages,
          {
            id: 'b-' + Date.now(),
            sender: 'BOT',
            status: 'SUCCESS',
            text: `🎉 **${res.message}**`,
            actionResult: res,
            timestamp: this.formatTime()
          }
        ]);
        this.ai.persistMessages();
      } else {
        this.ai.messages.set([
          ...this.messages,
          {
            id: 'b-' + Date.now(),
            sender: 'BOT',
            status: 'DENIED',
            text: `❌ Execution failed: ${res.message}`,
            timestamp: this.formatTime()
          }
        ]);
      }
    } catch (err: any) {
      this.ai.messages.set([
        ...this.messages,
        {
          id: 'b-' + Date.now(),
          sender: 'BOT',
          status: 'DENIED',
          text: `❌ Error executing task: ${err.message}`,
          timestamp: this.formatTime()
        }
      ]);
    } finally {
      this.isExecuting = false;
      this.scrollToBottom();
    }
  }

  cancelProposal(msg: SharedChatMessage): void {
    msg.status = 'INFO';
    msg.proposal = undefined;
    this.ai.messages.set([
      ...this.messages,
      {
        id: 'b-' + Date.now(),
        sender: 'BOT',
        status: 'INFO',
        text: 'Action cancelled. Let me know what else you would like to do!',
        timestamp: this.formatTime()
      }
    ]);
    this.ai.persistMessages();
  }

  viewStudent(s: StudentSearchResult): void {
    this.router.navigate(['/academics'], {
      queryParams: { tab: 'students', search: s.admissionNumber || s.studentName }
    });
  }

  private scrollToBottom(): void {
    setTimeout(() => {
      try {
        if (this.scrollViewport?.nativeElement) {
          const el = this.scrollViewport.nativeElement;
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        }
      } catch {}
    }, 60);
  }

  private formatTime(): string {
    const d = new Date();
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
}
