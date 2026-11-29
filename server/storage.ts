/**
 * Storage layer: the only place that queries the database.
 *
 * One repository per domain. Import the instances from here:
 *   import { userRepo, communityRepo } from './storage';
 */

// Domain repositories (classes for testing)
export { UserRepository } from './storage/users';
export { CommunityRepository } from './storage/communities';
export { CommunityForumRepository } from './storage/community-forum';
export { ProposalRepository } from './storage/proposals';
export { AmendmentRepository } from './storage/amendments';
export { SortitionRepository } from './storage/sortition';
export { DebateRepository } from './storage/debate';
export { NotificationRepository } from './storage/notifications';
export { PlatformRepository } from './storage/platform';
export { MediaRepository } from './storage/media';
export { LivekitRepository } from './storage/livekit';
export { DiscoveryRepository } from './storage/discovery';
export { SurveyRepository } from './storage/surveys';
export { AnalyticsRepository } from './storage/analytics';
export { CredentialRepository } from './storage/credentials';
export { MemberRemovalRepository } from './storage/member-removal';
export { KeyRepository } from './storage/keys';
export { PanelRepository } from './storage/panel';
export { JobRepository } from './storage/jobs';
export { EmailRepository } from './storage/email';
export { DiscordRepository } from './storage/discord';
export { PointsRepository } from './storage/points';

// Pre-instantiated repository instances (for use in routers)
import { UserRepository } from './storage/users';
import { CommunityRepository } from './storage/communities';
import { CommunityForumRepository } from './storage/community-forum';
import { ProposalRepository } from './storage/proposals';
import { AmendmentRepository } from './storage/amendments';
import { SortitionRepository } from './storage/sortition';
import { DebateRepository } from './storage/debate';
import { NotificationRepository } from './storage/notifications';
import { PlatformRepository } from './storage/platform';
import { MediaRepository } from './storage/media';
import { LivekitRepository } from './storage/livekit';
import { DiscoveryRepository } from './storage/discovery';
import { SurveyRepository } from './storage/surveys';
import { AnalyticsRepository } from './storage/analytics';
import { CredentialRepository } from './storage/credentials';
import { MemberRemovalRepository } from './storage/member-removal';
import { KeyRepository } from './storage/keys';
import { PanelRepository } from './storage/panel';
import { JobRepository } from './storage/jobs';
import { EmailRepository } from './storage/email';
import { DiscordRepository } from './storage/discord';
import { PointsRepository } from './storage/points';

export const userRepo = new UserRepository();
export const communityRepo = new CommunityRepository();
export const communityForumRepo = new CommunityForumRepository();
export const proposalRepo = new ProposalRepository();
export const amendmentRepo = new AmendmentRepository();
export const sortitionRepo = new SortitionRepository();
export const debateRepo = new DebateRepository();
export const notificationRepo = new NotificationRepository();
export const platformRepo = new PlatformRepository();
export const mediaRepo = new MediaRepository();
export const livekitRepo = new LivekitRepository();
export const discoveryRepo = new DiscoveryRepository();
export const surveyRepo = new SurveyRepository();
export const analyticsRepo = new AnalyticsRepository();
export const credentialRepo = new CredentialRepository();
export const memberRemovalRepo = new MemberRemovalRepository();
export const keyRepo = new KeyRepository();
export const panelRepo = new PanelRepository();
export const jobRepo = new JobRepository();
export const emailRepo = new EmailRepository();
export const discordRepo = new DiscordRepository();
export const pointsRepo = new PointsRepository();
