// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./Auction.sol";

contract AuctionV2 is Auction {
    // 新增状态变量 - 注意：只能追加，不能修改原有变量的顺序
    uint256 public version;
    mapping(address => uint256) public userBidCount;
    
    // 新增事件
    event VersionUpdated(uint256 newVersion);
    event UserBidCountIncreased(address indexed user, uint256 newCount);

    // 新增函数 - 只能添加，不能修改原有函数
    function setVersion(uint256 _version) external {
        require(msg.sender == seller, "Only seller");
        version = _version;
        emit VersionUpdated(_version);
    }

    function getUserBidCount(address user) external view returns (uint256) {
        return userBidCount[user];
    }

    // 重写 bid 函数，添加新功能
    function bid(address _paymentToken, uint256 _amount) 
        public 
        payable 
        override
    {
        super.bid(_paymentToken, _amount);
        
        // 新增功能：记录用户出价次数
        userBidCount[msg.sender]++;
        emit UserBidCountIncreased(msg.sender, userBidCount[msg.sender]);
    }

    // 新增功能：获取合约信息
    function getContractInfo() external view returns (
        address _seller,
        address _nftAddress,
        uint256 _tokenId,
        uint256 _version,
        bool _isActive
    ) {
        return (
            seller,
            nftAddress,
            tokenId,
            version,
            isActive()
        );
    }
}