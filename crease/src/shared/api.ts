export type ErrorRsp = {error: string; status: number}

export type Pt = {x: number; y: number}
export type FoldId = string

/** One finished attempt: folds made, punch point, holes produced. */
export type Attempt = {
  folds: FoldId[]
  punch: Pt
  holes: Pt[]
  matchedCount: number
  totalTarget: number
  won: boolean
}
export type DailyState = {
  status: 'playing' | 'won' | 'lost'
  attempts: Attempt[]
}
export type Streak = {count: number; best: number; lastDate: string | null}
export type CommunityPuzzle = {
  id: string
  name: string
  folds: FoldId[]
  punch: Pt
  targetHoles: Pt[]
  createdAt: number
  author?: string
  /** A built-in starter puzzle, not made by a player. */
  starter?: boolean
  postUrl?: string
}
export type PuzzleStats = {
  played: number
  solved: number
  tries1: number
  tries2: number
  tries3: number
  lost: number
}
/** What a post shows: today's daily or one community puzzle. */
export type PostKind =
  | {kind: 'daily'; dateKey: string}
  | {kind: 'maker'; puzzleId: string}

export type InitRsp = {
  post: PostKind
  username: string | null
  streak: Streak
  daily: DailyState | null
  community: CommunityPuzzle[]
  solved: string[]
  stats: PuzzleStats | null
  /** This player already shared a result on this post. */
  shared: boolean
  /** Set on an older daily post once today's post exists. */
  todayPostUrl: string | null
}
export type ResultReq = {
  puzzleId: string
  dateKey: string | null
  attempt: Attempt
  state: DailyState
}
export type ResultRsp = {streak: Streak; stats: PuzzleStats}
export type MakerReq = {name: string; folds: FoldId[]; punch: Pt}
export type MakerRsp = {puzzle: CommunityPuzzle; postUrl: string}
export type ShareReq = {text: string}
export type ShareRsp = {ok: boolean}

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  Init: 'api/init',
  Result: 'api/result',
  Maker: 'api/maker',
  Share: 'api/share',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
  OnDailyCron: 'internal/scheduler/daily-post',
} as const

export const EndpointMethod = {
  [Endpoint.Init]: 'GET',
  [Endpoint.Result]: 'POST',
  [Endpoint.Maker]: 'POST',
  [Endpoint.Share]: 'POST',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
  [Endpoint.OnDailyCron]: 'POST',
} as const satisfies {[endpoint in Endpoint]: string}
