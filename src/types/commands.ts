export enum CommandType {
  REGISTRATION = 'registration',   // @Dobby +N / -N / @mention
  LEAVE = 'leave',                 // @Dobby 假
  CANCEL_LEAVE = 'cancel_leave',   // @Dobby 銷假
  INTRODUCE = 'introduce',         // @Dobby (alone)
  OWE = 'owe',                     // @Dobby 欠 / @Dobby owe
  COMMAND_LIST = 'command_list',   // @Dobby command / @Dobby 指令
  PARTICIPANTS = 'participants',   // @Dobby participants / people / 報名人
  NEXT_EVENT = 'next_event',       // @Dobby next
  NEWS = 'news',                   // @Dobby news / announcement / 公告
  PAYMENT = 'payment',             // @Dobby payment / 付款
  SEASON_ANNOUNCEMENT = 'season_announcement', // @Dobby season 2026Q2（管理員限定）
  MEMORY_LIST = 'memory_list',     // @Dobby 記憶（管理員、私訊限定）
  MEMORY_FORGET = 'memory_forget', // @Dobby 忘記 3（管理員、私訊限定）
  MEMORY_ADD = 'memory_add',       // @Dobby 記住 內容（管理員、私訊限定）
  UNKNOWN = 'unknown',
}

export interface ParsedCommand {
  type: CommandType;
  rawText: string;
  /** For registration: +N or -N (e.g. "+1", "-2") */
  delta?: string;
  /** For season_announcement: the raw season code as typed (e.g. "2026Q2", "2026-q2") */
  seasonArg?: string;
  /** For memory_forget and memory_add: everything after the keyword, possibly empty. */
  memoryArg?: string;
}

export interface RegistrationTarget {
  isSelf: boolean;
  targetUserId?: string;   // from mention (mobile)
  targetName?: string;     // display name from mention or typed name
  parseError?: string;
}
