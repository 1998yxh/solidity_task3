// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts/proxy/beacon/UpgradeableBeacon.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import "@openzeppelin/contracts/proxy/beacon/BeaconProxy.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./Auction.sol";

interface IERC20Metadata {
    function decimals() external view returns (uint8);
}

contract AuctionFactoryBeacon is Initializable, OwnableUpgradeable {
    UpgradeableBeacon public beacon;

    //喂价
    mapping(address => AggregatorV3Interface) public priceFeeds;
    mapping(address => bool) public priceFeedSet;

    //记录拍卖合约
    address[] public auctions;
    mapping(address => address[]) public auctionsBySeller;

    //事件
    event BeaconUpgraded(address indexed newImplementation);
    event AuctionCreated(
        address indexed seller,
        address indexed nft,
        uint256 indexed tokenId,
        address auction,
        uint256 duration,
        uint256 startPriceUsd
    );
    event PriceFeedUpdated(address indexed token, address indexed feed);

    function initialize(address initalImpl) public initializer {
        require(initalImpl != address(0), "invalid impl");
        __Ownable_init(msg.sender);
        //beacon 的owner是工厂本身
        beacon = new UpgradeableBeacon(initalImpl, address(this));
    }

    //升级
    function upgradAuctionImpl(address newImpl) external onlyOwner {
        require(newImpl != address(0), "invalid impl");
        beacon.upgradeTo(newImpl);
        emit BeaconUpgraded(newImpl);
    }

    //喂价
    function setPriceFeed(address token, address feed) external onlyOwner {
        // require(token != address(0) && feed != address(0), "invalid addr");
        require(feed != address(0), "invalid addr");
        priceFeeds[token] = AggregatorV3Interface(feed);
        priceFeedSet[token] = true;
        emit PriceFeedUpdated(token, feed);
    }

    //报价
    function quoteUSD(
        address token,
        uint256 amount
    ) public view returns (uint256 usd8) {
        AggregatorV3Interface feed = priceFeeds[token];
        require(address(feed) != address(0), "no price feed");
        (, int256 price, , , ) = feed.latestRoundData();
        require(price > 0, "invalid price");
        uint8 fedc = feed.decimals();
        uint8 tdecimals = address(0) == token
            ? 18
            : IERC20Metadata(token).decimals();

        uint256 raw = Math.mulDiv(amount, uint256(price), 10 ** tdecimals);

        //进度转化为8位usd
        if (fedc > 8) {
            usd8 = raw / (10 ** (fedc - 8));
        } else if (fedc < 8) {
            usd8 = raw * (10 ** (8 - fedc));
        } else {
            usd8 = raw;
        }
        return usd8;
    }

    //创建拍卖
    function createAuction(
        address nft,
        uint256 tokenId,
        address /**payToken*/,
        uint256 duration,
        uint256 startPriceUsd
    ) external returns (address) {
        require(nft != address(0), "invalid nft");
        require(duration >= 1 hours && duration <= 30 days, "invalid duration");
        require(startPriceUsd > 0, "invalid start price");
        // require(priceFeedSet[payToken], "no price feed");

        bytes memory data = abi.encodeWithSelector(
            Auction.initialize.selector,
            address(this),
            msg.sender,
            nft,
            tokenId,
            duration,
            startPriceUsd
        );

        address auction = address(new BeaconProxy(address(beacon), data));
        //记录auction
        auctions.push(auction);
        auctionsBySeller[msg.sender].push(auction);
        //将卖家的NFT转到拍卖合约中
        IERC721(nft).safeTransferFrom(msg.sender, auction, tokenId);

        emit AuctionCreated(
            msg.sender,
            nft,
            tokenId,
            auction,
            duration,
            startPriceUsd
        );
        return auction;
    }

    function allAuctionsLength() external view returns (uint256) {
        return auctions.length;
    }

    function auctionsBySellerLength(
        address seller
    ) external view returns (uint256) {
        return auctionsBySeller[seller].length;
    }
}