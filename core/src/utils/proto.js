/**
 * Proto 加载与消息类型管理
 */

const protobuf = require('protobufjs');
const { getResourcePath } = require('../config/runtime-paths');
const { log } = require('./utils');

// Proto 根对象与所有消息类型
let root = null;
const types = {};
let protoReadyResolve = null;
let protoReadyPromise = null;

function getProtoReadyPromise() {
    if (!protoReadyPromise) {
        protoReadyPromise = new Promise((resolve) => {
            protoReadyResolve = resolve;
        });
    }
    return protoReadyPromise;
}

async function loadProto() {
    log('系统', '正在加载 Protobuf 定义...');
    root = new protobuf.Root();
    await root.load([
        getResourcePath('proto', 'game.proto'),
        getResourcePath('proto', 'userpb.proto'),
        getResourcePath('proto', 'plantpb.proto'),
        getResourcePath('proto', 'corepb.proto'),
        getResourcePath('proto', 'shoppb.proto'),
        getResourcePath('proto', 'friendpb.proto'),
        getResourcePath('proto', 'visitpb.proto'),
        getResourcePath('proto', 'weatherpb.proto'),
        getResourcePath('proto', 'notifypb.proto'),
        getResourcePath('proto', 'taskpb.proto'),
        getResourcePath('proto', 'itempb.proto'),
        getResourcePath('proto', 'emailpb.proto'),
        getResourcePath('proto', 'mallpb.proto'),
        getResourcePath('proto', 'redpacketpb.proto'),
        getResourcePath('proto', 'qqvippb.proto'),
        getResourcePath('proto', 'sharepb.proto'),
        getResourcePath('proto', 'illustratedpb.proto'),
        getResourcePath('proto', 'interactpb.proto'),
        getResourcePath('proto', 'dogpb.proto'),
        getResourcePath('proto', 'activitypb.proto'),
        getResourcePath('proto', 'pet-diary.proto'),
        getResourcePath('proto', 'milk-tea.proto'),
        getResourcePath('proto', 'mysteryshoppb.proto'),
        getResourcePath('proto', 'acepb.proto'),
        getResourcePath('proto', 'careerpb.proto'),
        getResourcePath('proto', 'paypb.proto'),
        getResourcePath('proto', 'collectionpb.proto'),
        getResourcePath('proto', 'skinpb.proto'),
        getResourcePath('proto', 'avatarframepb.proto'),
        getResourcePath('proto', 'muge.proto'),
        getResourcePath('proto', 'maple-market.proto'),
        getResourcePath('proto', 'giftcode.proto'),
        getResourcePath('proto', 'rare-shop.proto'),
        getResourcePath('proto', 'close-friend.proto'),
    ], { keepCase: true });

    for (const name of ['MilkTeaOperateRequest', 'MilkTeaOperateReply', 'MilkTeaGetGroupReply']) {
        types[name] = root.lookupType(`gamepb.activitypb.${name}`);
    }

    // 牧歌初启（muge.proto 自带 Muge* 系列，和 activitypb 的 List/Operate 共用服务名）
    for (const name of ['MugeListReply', 'MugeOperateRequest', 'MugeOperateReply']) {
        types[name] = root.lookupType(`gamepb.activitypb.${name}`);
    }

    types.MapleMarketOperateRequest = root.lookupType('gamepb.activitypb.MapleMarketOperateRequest');

    // Manual gift codes and the server-refreshed rare shop.
    types.GiftCodeRedeemRequest = root.lookupType('gamepb.giftcode.GiftCodeRedeemRequest');
    for (const name of ['RefreshShopInfoRequest', 'RefreshShopInfoReply', 'RefreshShopBuyRequest', 'RefreshShopBuyReply']) {
        types[name] = root.lookupType(`gamepb.shoppb.${name}`);
    }

    for (const name of require('../services/close-friend').CLOSE_FRIEND_PROTO_TYPES) {
        types[name] = root.lookupType(`gamepb.closefriendpb.${name}`);
    }

    // 藏品（蓝晶）
    types.GetCollectionsRequest = root.lookupType('gamepb.collectionpb.GetCollectionsRequest');
    types.GetCollectionsReply = root.lookupType('gamepb.collectionpb.GetCollectionsReply');
    for (const name of [
      'UpgradeCollectionRequest',
      'UpgradeCollectionReply',
      'ClaimCollectionRewardRequest',
      'ClaimCollectionRewardReply',
      'SwitchSceneDisplayRequest',
      'SwitchSceneDisplayReply',
    ]) {
      types[name] = root.lookupType(`gamepb.collectionpb.${name}`);
    }

    // 装扮（皮肤）与头像框
    for (const name of [
        'SkinsOwnedRequest',
        'SkinsOwnedReply',
        'SkinsEquippedRequest',
        'SkinsEquippedReply',
        'EquipRequest',
        'EquipReply',
        'MarkAsViewedRequest',
        'MarkAsViewedReply',
        'SkinChangeNotify',
    ]) {
        types[name] = root.lookupType(`gamepb.skinpb.${name}`);
    }
    types.SkinEquipRequest = types.EquipRequest;
    types.SkinEquipReply = types.EquipReply;

    for (const name of ['AvatarFramesOwnedRequest', 'AvatarFramesOwnedReply', 'AvatarFrameRedDotNotify']) {
  types.UpdateEquipRequest = root.lookupType("gamepb.avatarframepb.UpdateEquipRequest");
  types.UpdateEquipAltRequest = root.lookupType("gamepb.avatarframepb.UpdateEquipAltRequest");
  types.UpdateEquipReply = root.lookupType("gamepb.avatarframepb.UpdateEquipReply");
  types.AvatarFrameEquipRequest = root.lookupType("gamepb.avatarframepb.EquipRequest");
  types.AvatarFrameEquipReply = root.lookupType("gamepb.avatarframepb.EquipReply");
  types.AvatarFrameUnequipRequest = root.lookupType("gamepb.avatarframepb.UnequipRequest");
  types.AvatarFrameUnequipReply = root.lookupType("gamepb.avatarframepb.UnequipReply");
        types[name] = root.lookupType(`gamepb.avatarframepb.${name}`);
    }

    // 网关
    types.GateMessage = root.lookupType('gatepb.Message');
    types.GateMeta = root.lookupType('gatepb.Meta');
    types.EventMessage = root.lookupType('gatepb.EventMessage');

    // 用户
    types.LoginRequest = root.lookupType('gamepb.userpb.LoginRequest');
    types.LoginReply = root.lookupType('gamepb.userpb.LoginReply');
    types.PlayerLoginRequest = root.lookupType('gamepb.userpb.PlayerLoginRequest');
    types.PlayerLoginReply = root.lookupType('gamepb.userpb.PlayerLoginReply');
    types.HeartbeatRequest = root.lookupType('gamepb.userpb.HeartbeatRequest');
    types.HeartbeatReply = root.lookupType('gamepb.userpb.HeartbeatReply');
    types.ReportArkClickRequest = root.lookupType('gamepb.userpb.ReportArkClickRequest');
    types.ReportArkClickReply = root.lookupType('gamepb.userpb.ReportArkClickReply');
    types.AntiDataRequest = root.lookupType('gamepb.acepb.AntiDataRequest');
    types.AntiDataReply = root.lookupType('gamepb.acepb.AntiDataReply');
    types.CareerInfoGetRequest = root.lookupType('gamepb.careerpb.CareerInfoGetRequest');
    types.CareerInfoGetReply = root.lookupType('gamepb.careerpb.CareerInfoGetReply');
    types.GetRechargeInfoRequest = root.lookupType('gamepb.paypb.GetRechargeInfoRequest');
    types.GetRechargeInfoReply = root.lookupType('gamepb.paypb.GetRechargeInfoReply');

    // 农场
    types.AllLandsRequest = root.lookupType('gamepb.plantpb.AllLandsRequest');
    types.AllLandsReply = root.lookupType('gamepb.plantpb.AllLandsReply');
    types.HarvestRequest = root.lookupType('gamepb.plantpb.HarvestRequest');
    types.HarvestReply = root.lookupType('gamepb.plantpb.HarvestReply');
    types.WaterLandRequest = root.lookupType('gamepb.plantpb.WaterLandRequest');
    types.WaterLandReply = root.lookupType('gamepb.plantpb.WaterLandReply');
    types.FarmingRequest = root.lookupType('gamepb.plantpb.FarmingRequest');
    types.FarmingReply = root.lookupType('gamepb.plantpb.FarmingReply');
    types.WeedOutRequest = root.lookupType('gamepb.plantpb.WeedOutRequest');
    types.WeedOutReply = root.lookupType('gamepb.plantpb.WeedOutReply');
    types.InsecticideRequest = root.lookupType('gamepb.plantpb.InsecticideRequest');
    types.InsecticideReply = root.lookupType('gamepb.plantpb.InsecticideReply');
    types.RemovePlantRequest = root.lookupType('gamepb.plantpb.RemovePlantRequest');
    types.RemovePlantReply = root.lookupType('gamepb.plantpb.RemovePlantReply');
    types.PutInsectsRequest = root.lookupType('gamepb.plantpb.PutInsectsRequest');
    types.PutInsectsReply = root.lookupType('gamepb.plantpb.PutInsectsReply');
    types.PutWeedsRequest = root.lookupType('gamepb.plantpb.PutWeedsRequest');
    types.PutWeedsReply = root.lookupType('gamepb.plantpb.PutWeedsReply');
    types.PutSocialItemRequest = root.lookupType('gamepb.plantpb.PutSocialItemRequest');
    types.PutSocialItemReply = root.lookupType('gamepb.plantpb.PutSocialItemReply');
    types.UpgradeLandRequest = root.lookupType('gamepb.plantpb.UpgradeLandRequest');
    types.UpgradeLandReply = root.lookupType('gamepb.plantpb.UpgradeLandReply');
    types.UnlockLandRequest = root.lookupType('gamepb.plantpb.UnlockLandRequest');
    types.UnlockLandReply = root.lookupType('gamepb.plantpb.UnlockLandReply');
    types.CheckCanOperateRequest = root.lookupType('gamepb.plantpb.CheckCanOperateRequest');
    types.CheckCanOperateReply = root.lookupType('gamepb.plantpb.CheckCanOperateReply');
    types.FertilizeRequest = root.lookupType('gamepb.plantpb.FertilizeRequest');
    types.FertilizeReply = root.lookupType('gamepb.plantpb.FertilizeReply');

    // 背包/仓库
    types.BagRequest = root.lookupType('gamepb.itempb.BagRequest');
    types.BagReply = root.lookupType('gamepb.itempb.BagReply');
    types.SellRequest = root.lookupType('gamepb.itempb.SellRequest');
    types.SellReply = root.lookupType('gamepb.itempb.SellReply');
    types.UseRequest = root.lookupType('gamepb.itempb.UseRequest');
    types.UseReply = root.lookupType('gamepb.itempb.UseReply');
    types.BatchUseRequest = root.lookupType('gamepb.itempb.BatchUseRequest');
    types.BatchUseReply = root.lookupType('gamepb.itempb.BatchUseReply');
    types.PlantRequest = root.lookupType('gamepb.plantpb.PlantRequest');
    types.PlantReply = root.lookupType('gamepb.plantpb.PlantReply');
    types.PlantItem = root.lookupType('gamepb.plantpb.PlantItem');

    // 商店
    types.ShopProfilesRequest = root.lookupType('gamepb.shoppb.ShopProfilesRequest');
    types.ShopProfilesReply = root.lookupType('gamepb.shoppb.ShopProfilesReply');
    types.ShopInfoRequest = root.lookupType('gamepb.shoppb.ShopInfoRequest');
    types.ShopInfoReply = root.lookupType('gamepb.shoppb.ShopInfoReply');
    types.BuyGoodsRequest = root.lookupType('gamepb.shoppb.BuyGoodsRequest');
    types.BuyGoodsReply = root.lookupType('gamepb.shoppb.BuyGoodsReply');
    types.GetMonthCardInfosRequest = root.lookupType('gamepb.mallpb.GetMonthCardInfosRequest');
    types.GetMonthCardInfosReply = root.lookupType('gamepb.mallpb.GetMonthCardInfosReply');
    types.ClaimMonthCardRewardRequest = root.lookupType('gamepb.mallpb.ClaimMonthCardRewardRequest');
    types.ClaimMonthCardRewardReply = root.lookupType('gamepb.mallpb.ClaimMonthCardRewardReply');
    types.GetTodayClaimStatusRequest = root.lookupType('gamepb.redpacketpb.GetTodayClaimStatusRequest');
    types.GetTodayClaimStatusReply = root.lookupType('gamepb.redpacketpb.GetTodayClaimStatusReply');
    types.ClaimRedPacketRequest = root.lookupType('gamepb.redpacketpb.ClaimRedPacketRequest');
    types.ClaimRedPacketReply = root.lookupType('gamepb.redpacketpb.ClaimRedPacketReply');
    types.GetMallListBySlotTypeRequest = root.lookupType('gamepb.mallpb.GetMallListBySlotTypeRequest');
    types.GetMallListBySlotTypeResponse = root.lookupType('gamepb.mallpb.GetMallListBySlotTypeResponse');
    types.MallGoods = root.lookupType('gamepb.mallpb.MallGoods');
    types.PurchaseRequest = root.lookupType('gamepb.mallpb.PurchaseRequest');
    types.PurchaseResponse = root.lookupType('gamepb.mallpb.PurchaseResponse');
    // 牧场商城（slot_type=6）走官方字段布局，与农场商城那套私有 bytes 布局并存互不影响。
    types.RanchMallListRequest = root.lookupType('gamepb.mallpb.RanchMallListRequest');
    types.RanchMallGoods = root.lookupType('gamepb.mallpb.RanchMallGoods');
    types.RanchMallShareInfo = root.lookupType('gamepb.mallpb.RanchMallShareInfo');
    types.RanchMallPurchaseRequest = root.lookupType('gamepb.mallpb.RanchMallPurchaseRequest');
    types.RanchMallPurchaseResponse = root.lookupType('gamepb.mallpb.RanchMallPurchaseResponse');
    types.GetActiveMysteryNPCRequest = root.lookupType('gamepb.mysteryshoppb.GetActiveNPCRequest');
    types.GetActiveMysteryNPCReply = root.lookupType('gamepb.mysteryshoppb.GetActiveNPCReply');
    types.BuyMysteryShopRequest = root.lookupType('gamepb.mysteryshoppb.BuyRequest');
    types.BuyMysteryShopReply = root.lookupType('gamepb.mysteryshoppb.BuyReply');
    types.AbandonMysteryShopRequest = root.lookupType('gamepb.mysteryshoppb.AbandonRequest');
    types.AbandonMysteryShopReply = root.lookupType('gamepb.mysteryshoppb.AbandonReply');
    types.RefreshVipInfoRequest = root.lookupType('gamepb.qqvippb.RefreshVipInfoRequest');
    types.RefreshVipInfoReply = root.lookupType('gamepb.qqvippb.RefreshVipInfoReply');
    types.GetQQVipRewardsStatusRequest = root.lookupType('gamepb.qqvippb.GetQQVipRewardsStatusRequest');
    types.GetQQVipRewardsStatusReply = root.lookupType('gamepb.qqvippb.GetQQVipRewardsStatusReply');
    types.ClaimQQVipRewardsRequest = root.lookupType('gamepb.qqvippb.ClaimQQVipRewardsRequest');
    types.ClaimQQVipRewardsReply = root.lookupType('gamepb.qqvippb.ClaimQQVipRewardsReply');
    types.CheckCanShareRequest = root.lookupType('gamepb.sharepb.CheckCanShareRequest');
    types.CheckCanShareReply = root.lookupType('gamepb.sharepb.CheckCanShareReply');
    types.ReportShareRequest = root.lookupType('gamepb.sharepb.ReportShareRequest');
    types.ReportShareReply = root.lookupType('gamepb.sharepb.ReportShareReply');
    types.SweetPotatoReportShareRequest = root.lookupType('gamepb.sharepb.SweetPotatoReportShareRequest');
    types.ClaimShareRewardRequest = root.lookupType('gamepb.sharepb.ClaimShareRewardRequest');
    types.ClaimShareRewardReply = root.lookupType('gamepb.sharepb.ClaimShareRewardReply');
    types.RanchReportShareRequest = root.lookupType('gamepb.sharepb.RanchReportShareRequest');
    types.RanchReportShareReply = root.lookupType('gamepb.sharepb.RanchReportShareReply');
    types.RanchClaimShareRewardRequest = root.lookupType('gamepb.sharepb.RanchClaimShareRewardRequest');
    types.RanchClaimShareRewardReply = root.lookupType('gamepb.sharepb.RanchClaimShareRewardReply');
    types.GetIllustratedListV2Request = root.lookupType('gamepb.illustratedpb.GetIllustratedListV2Request');
    types.GetIllustratedListV2Reply = root.lookupType('gamepb.illustratedpb.GetIllustratedListV2Reply');
    types.ClaimAllRewardsV2Request = root.lookupType('gamepb.illustratedpb.ClaimAllRewardsV2Request');
    types.ClaimAllRewardsV2Reply = root.lookupType('gamepb.illustratedpb.ClaimAllRewardsV2Reply');
    types.CoreItem = root.lookupType('corepb.Item');

    // 活动
    types.ActivityGetGroupRequest = root.lookupType('gamepb.activitypb.GetGroupRequest');
    types.ActivityGetGroupReply = root.lookupType('gamepb.activitypb.GetGroupReply');
    types.ActivityOperateRequest = root.lookupType('gamepb.activitypb.OperateRequest');
    types.ActivityOperateReply = root.lookupType('gamepb.activitypb.OperateReply');
    // 萌宠成长日记（S3）操作协议，来自官方小程序 1.14.0.1 编码器
    for (const name of ['PetDiaryOperateRequest', 'PetDiaryOperateReply', 'PetDiaryGetGroupReply']) {
        types[name] = root.lookupType(`gamepb.activitypb.${name}`);
    }
    types.ActivityRandomShopInfo = root.lookupType('gamepb.activitypb.RandomShopInfo');
    types.ActivityExchangeShopInfo = root.lookupType('gamepb.activitypb.ExchangeShopInfo');
    types.ActivityExchangeShopOperateParams = root.lookupType('gamepb.activitypb.ExchangeShopOperateParams');
    types.ActivityDrawInfo = root.lookupType('gamepb.activitypb.DrawInfo');
    types.ActivityDrawResult = root.lookupType('gamepb.activitypb.DrawResult');
    types.ActivityQingmeiClaimParams = root.lookupType('gamepb.activitypb.QingmeiClaimParams');
    types.ActivityQingmeiWineStartParams = root.lookupType('gamepb.activitypb.QingmeiWineStartParams');
    types.ActivityQingmeiWineBrewParams = root.lookupType('gamepb.activitypb.QingmeiWineBrewParams');
    types.ActivityQingmeiWineSellParams = root.lookupType('gamepb.activitypb.QingmeiWineSellParams');
    types.ActivityQingmeiPreviewResult = root.lookupType('gamepb.activitypb.QingmeiPreviewResult');
    types.ActivityQingmeiBrewResult = root.lookupType('gamepb.activitypb.QingmeiBrewResult');
    types.ActivityQingmeiSellResult = root.lookupType('gamepb.activitypb.QingmeiSellResult');
    types.ActivityQingmeiClaimResult = root.lookupType('gamepb.activitypb.QingmeiClaimResult');
    types.ActivityActivityInfo = root.lookupType('gamepb.activitypb.ActivityInfo');
    types.ActivityListRequest = root.lookupType('gamepb.activitypb.ListRequest');
    types.ActivityListReply = root.lookupType('gamepb.activitypb.ListReply');
    types.ActivityStarRecordInfo = root.lookupType('gamepb.activitypb.StarRecordInfo');
    types.ActivityStarRecordClaimResult = root.lookupType('gamepb.activitypb.StarRecordClaimResult');
    types.ActivityBodyPetDiary = root.lookupType('gamepb.activitypb.ActivityBodyPetDiary');
    types.ActivityPetDiaryPhotoWall = root.lookupType('gamepb.activitypb.PetDiaryPhotoWall');
    types.ActivityPetDiaryPhotoEntry = root.lookupType('gamepb.activitypb.PetDiaryPhotoEntry');

    // 天气
    types.GetWeatherStatusRequest = root.lookupType('gamepb.weatherpb.GetWeatherStatusRequest');
    types.GetWeatherStatusReply = root.lookupType('gamepb.weatherpb.GetWeatherStatusReply');

    // 好友
    types.GetAllFriendsRequest = root.lookupType('gamepb.friendpb.GetAllRequest');
    types.GetAllFriendsReply = root.lookupType('gamepb.friendpb.GetAllReply');
    types.GetApplicationsRequest = root.lookupType('gamepb.friendpb.GetApplicationsRequest');
    types.GetApplicationsReply = root.lookupType('gamepb.friendpb.GetApplicationsReply');
    types.AcceptFriendsRequest = root.lookupType('gamepb.friendpb.AcceptFriendsRequest');
    types.AcceptFriendsReply = root.lookupType('gamepb.friendpb.AcceptFriendsReply');
    types.SyncAllFriendsRequest = root.lookupType('gamepb.friendpb.SyncAllRequest');
    types.SyncAllFriendsReply = root.lookupType('gamepb.friendpb.SyncAllReply');
    types.GetGameFriendsRequest = root.lookupType('gamepb.friendpb.GetGameFriendsRequest');
    types.DelFriendRequest = root.lookupType('gamepb.friendpb.DelFriendRequest');
    types.DelFriendReply = root.lookupType('gamepb.friendpb.DelFriendReply');

    // 访问
    types.VisitEnterRequest = root.lookupType('gamepb.visitpb.EnterRequest');
    types.VisitEnterReply = root.lookupType('gamepb.visitpb.EnterReply');
    types.VisitLeaveRequest = root.lookupType('gamepb.visitpb.LeaveRequest');
    types.VisitLeaveReply = root.lookupType('gamepb.visitpb.LeaveReply');
    types.BriefDogInfo = root.lookupType('gamepb.visitpb.BriefDogInfo');
    // 通过分享链接加好友：ApplyFriend 用 Enter 回包的 apply_token
    types.ApplyFriendRequest = root.lookupType('gamepb.friendpb.ApplyFriendRequest');
    types.ApplyFriendReply = root.lookupType('gamepb.friendpb.ApplyFriendReply');
    // 用户设置（好友拜访开关）
    types.GetUserSettingsRequest = root.lookupType('gamepb.userpb.GetUserSettingsRequest');
    types.GetUserSettingsReply = root.lookupType('gamepb.userpb.GetUserSettingsReply');
    types.UserSettings = root.lookupType('gamepb.userpb.UserSettings');
    types.SetUserSettingsRequest = root.lookupType('gamepb.userpb.SetUserSettingsRequest');
    types.SetUserSettingsReply = root.lookupType('gamepb.userpb.SetUserSettingsReply');
    types.GetDogInfoRequest = root.lookupType('gamepb.dogpb.GetDogInfoRequest');
    types.GetDogInfoReply = root.lookupType('gamepb.dogpb.GetDogInfoReply');
    types.ClaimSkillGiftsRequest = root.lookupType('gamepb.dogpb.ClaimSkillGiftsRequest');
    types.ClaimSkillGiftsReply = root.lookupType('gamepb.dogpb.ClaimSkillGiftsReply');
    types.PendingGiftCountNotify = root.lookupType('gamepb.dogpb.PendingGiftCountNotify');
    types.DeployDogRequest = root.lookupType('gamepb.dogpb.DeployDogRequest');
    types.DeployDogReply = root.lookupType('gamepb.dogpb.DeployDogReply');
    types.WithdrawDogRequest = root.lookupType('gamepb.dogpb.WithdrawDogRequest');
    types.WithdrawDogReply = root.lookupType('gamepb.dogpb.WithdrawDogReply');
    types.AddFoodRequest = root.lookupType('gamepb.dogpb.AddFoodRequest');
    types.AddFoodReply = root.lookupType('gamepb.dogpb.AddFoodReply');
    types.GetProtectLogsRequest = root.lookupType('gamepb.dogpb.GetProtectLogsRequest');
    types.GetProtectLogsReply = root.lookupType('gamepb.dogpb.GetProtectLogsReply');


    // 任务
    types.TaskInfoRequest = root.lookupType('gamepb.taskpb.TaskInfoRequest');
    types.TaskInfoReply = root.lookupType('gamepb.taskpb.TaskInfoReply');
    types.ClaimTaskRewardRequest = root.lookupType('gamepb.taskpb.ClaimTaskRewardRequest');
    types.ClaimTaskRewardReply = root.lookupType('gamepb.taskpb.ClaimTaskRewardReply');
    types.BatchClaimTaskRewardRequest = root.lookupType('gamepb.taskpb.BatchClaimTaskRewardRequest');
    types.BatchClaimTaskRewardReply = root.lookupType('gamepb.taskpb.BatchClaimTaskRewardReply');
    types.ClaimDailyRewardRequest = root.lookupType('gamepb.taskpb.ClaimDailyRewardRequest');
    types.ClaimDailyRewardReply = root.lookupType('gamepb.taskpb.ClaimDailyRewardReply');

    // 邮箱
    types.GetEmailListRequest = root.lookupType('gamepb.emailpb.GetEmailListRequest');
    types.GetEmailListReply = root.lookupType('gamepb.emailpb.GetEmailListReply');
    types.ClaimEmailRequest = root.lookupType('gamepb.emailpb.ClaimEmailRequest');
    types.ClaimEmailReply = root.lookupType('gamepb.emailpb.ClaimEmailReply');
    types.BatchClaimEmailRequest = root.lookupType('gamepb.emailpb.BatchClaimEmailRequest');
    types.BatchClaimEmailReply = root.lookupType('gamepb.emailpb.BatchClaimEmailReply');

    // 服务器推送通知
    types.LandsNotify = root.lookupType('gamepb.plantpb.LandsNotify');
    types.BasicNotify = root.lookupType('gamepb.userpb.BasicNotify');
    types.KickoutNotify = root.lookupType('gatepb.KickoutNotify');
    types.FriendApplicationReceivedNotify = root.lookupType('gamepb.friendpb.FriendApplicationReceivedNotify');
    types.FriendAddedNotify = root.lookupType('gamepb.friendpb.FriendAddedNotify');
    types.InteractRecordsRequest = root.lookupType('gamepb.interactpb.InteractRecordsRequest');
    types.InteractRecordsReply = root.lookupType('gamepb.interactpb.InteractRecordsReply');
    types.ItemNotify = root.lookupType('gamepb.itempb.ItemNotify');
    types.RechargeInfoNotify = root.lookupType('gamepb.paypb.RechargeInfoNotify');
    types.GoodsUnlockNotify = root.lookupType('gamepb.shoppb.GoodsUnlockNotify');
    types.TaskInfoNotify = root.lookupType('gamepb.taskpb.TaskInfoNotify');

    // 宠物
    types.ActivateDogRequest = root.lookupType('gamepb.dogpb.ActivateDogRequest');
    types.ActivateDogReply = root.lookupType('gamepb.dogpb.ActivateDogReply');

    // Proto 加载完成
    log('系统', 'Protobuf 定义加载完成');
    if (protoReadyResolve) protoReadyResolve(true);
}

function getRoot() {
    return root;
}

async function waitForProtoReady() {
    if (root) return true;
    await getProtoReadyPromise();
    return true;
}

module.exports = { loadProto, types, getRoot, waitForProtoReady };
